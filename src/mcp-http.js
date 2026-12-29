'use strict';
// The MCP server over HTTP (Streamable HTTP), on the same local port as the
// dashboard: http://127.0.0.1:4777/mcp. For agents that take a URL instead of a
// command: frameworks, IDEs, containers that forward a port, agents in another language.
//
//   /mcp?agent=codex            who you are on the board (or the header X-AgentHaven-Agent)
//   /mcp?agent=codex&workspace=shop&tools=code,review
//
// Both generations of the protocol are served:
// - 2026-07-28 and later: no session. Every POST stands on its own; who calls is
//   the agent name in the URL (or the client's own name), so give each agent its own.
//   `subscriptions/listen` answers with an open event stream.
// - up to 2025-11-25: `initialize` opens a session (`Mcp-Session-Id`), a GET opens its
//   event stream and a DELETE ends it.
//
// The name in the URL is the agent: every connection with that name is the same agent
// and goes on with the claims it had. Without one, each session of the older protocol
// gets a board name of its own ("claude-code", "claude-code#2"), as over stdio.
//
// The Host, Origin and Fetch Metadata checks of src/server.js run before anything here.
// An agent that arrives this way is always an agent: a name that belongs to a person is refused.
const crypto = require('node:crypto');
const { Store } = require('./store');
const { createHandler, clientName, isModern, parseProfiles, PROTOCOL_VERSIONS, MODERN_VERSIONS, META } = require('./mcp');

const LIMITS = { body: 4e6, sessions: 200, agents: 200, batch: 50, idleMs: 2 * 3600 * 1000, sweepMs: 60000, pingMs: 15000 };
const NAMED = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' }; // what Mcp-Name repeats
const HTTP_OF = { [-32601]: 404, [-32602]: 400, [-32020]: 400, [-32021]: 400, [-32022]: 400, [-32600]: 400 };

const rpcError = (code, message, id = null, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });

// A header value outside plain ASCII travels as =?base64?...?=.
function decode(value) {
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value);
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : value;
}

// The headers repeat what the body says, so a proxy can route without reading it.
// They must agree: otherwise a proxy allows one tool and this server runs another.
function headerProblem(headers, msg) {
  const version = msg.params?._meta?.[META.protocolVersion];
  const pairs = [['mcp-protocol-version', version], ['mcp-method', msg.method]];
  if (NAMED[msg.method]) pairs.push(['mcp-name', msg.params?.[NAMED[msg.method]]]);
  for (const [name, body] of pairs) {
    if (headers[name] === undefined) return `Header mismatch: ${name} is required`;
    if (decode(headers[name]) !== String(body)) return `Header mismatch: ${name} does not match the request body`;
  }
  return null;
}

function create({ storeFor, now = Date.now, onError = () => {} }) {
  const sessions = new Map(); // Mcp-Session-Id -> { handle, stream, used }
  const agents = new Map(); // workspace, name and tools -> { handle, used }, for the protocol without sessions
  const streams = new Set(); // open event streams

  const close = (map, key) => { const e = map.get(key); if (!e) return; map.delete(key); try { e.handle.close(); } catch (err) { onError(err); } e.stream?.end(); };
  const busy = (e) => Boolean(e.stream) || e.handle.listening() > 0;
  // Keeps the maps small: the longest unused entry makes room.
  const room = (map, max) => {
    if (map.size < max) return;
    const idle = [...map].filter(([, e]) => !busy(e)).sort((a, b) => a[1].used - b[1].used)[0];
    if (idle) close(map, idle[0]);
  };
  const sweep = () => { for (const map of [sessions, agents]) for (const [key, e] of [...map]) if (!busy(e) && now() - e.used > LIMITS.idleMs) close(map, key); };
  const sweeper = setInterval(sweep, LIMITS.sweepMs);
  sweeper.unref?.();

  function json(res, status, body, headers = {}) {
    if (res.headersSent) return;
    res.writeHead(status, { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  function events(res, onClose) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
    res.write(':\n\n');
    const ping = setInterval(() => res.write(':\n\n'), LIMITS.pingMs);
    const stream = {
      send: (msg) => { if (!res.writableEnded) res.write(`event: message\ndata: ${JSON.stringify(msg)}\n\n`); },
      end: () => { clearInterval(ping); streams.delete(stream); if (!res.writableEnded) res.end(); },
    };
    streams.add(stream);
    res.on('close', () => { clearInterval(ping); streams.delete(stream); onClose(); });
    return stream;
  }

  // Who calls, on which board, with which tools: from the URL, or the header the HTTP API uses.
  function caller(req, url) {
    const q = url.searchParams;
    const given = q.get('agent') ?? req.headers['x-agenthaven-agent'];
    const agent = given === undefined || given === null || given === '' ? undefined : clientName(given);
    const tools = q.get('tools') || undefined;
    parseProfiles(tools); // refuses an unknown profile here, with its name
    const store = storeFor(q.get('workspace') || undefined);
    return { store, agent, tools };
  }
  const refusePerson = (store, name) => {
    if (name && Store.isHumanName(store.view(), name)) throw Object.assign(new Error(`"${name}" is a person on this board; an agent picks its own name (…/mcp?agent=<name>)`), { code: 'CONFLICT' });
  };
  // A named agent keeps one identity over all its connections, also after a restart of this
  // server; the name is free for others only when its last connection is gone.
  const identity = (store, name) => ({
    session: `http:${name}`.slice(0, 100),
    release: () => ![...sessions.values(), ...agents.values()].some((e) => e.who === `${store.workspace}/${name}`),
  });
  const nameIn = (msg) => (isModern(msg) ? msg.params?._meta?.[META.clientInfo] : msg.params?.clientInfo)?.name;

  function modern(req, res, msg, who) {
    if (msg.id === undefined) return json(res, 202);
    const problem = headerProblem(req.headers, msg);
    const version = msg.params?._meta?.[META.protocolVersion];
    // An unknown version is said first: that answer tells a client what to try instead.
    if (problem && !(typeof version === 'string' && !MODERN_VERSIONS.includes(version))) return json(res, 400, rpcError(-32020, problem, msg.id));
    const name = who.agent || clientName(nameIn(msg));
    refusePerson(who.store, name);
    const key = JSON.stringify([who.store.workspace, name, who.tools || '']);
    let entry = agents.get(key);
    if (!entry) {
      room(agents, LIMITS.agents);
      entry = { who: `${who.store.workspace}/${name}`, handle: createHandler({ store: who.store, agent: name, tools: who.tools, cwd: null, ...identity(who.store, name) }), used: now() };
      agents.set(key, entry);
    }
    entry.used = now();
    if (msg.method !== 'subscriptions/listen') {
      const answer = entry.handle(msg);
      return json(res, answer.error ? HTTP_OF[answer.error.code] || 200 : 200, answer);
    }
    // Two clients may use the same request id: inside, each stream gets an id of its own.
    const inner = crypto.randomUUID();
    let stream = null;
    const waiting = [];
    const outward = (m) => {
      const tagged = m.params?._meta ? { ...m, params: { ...m.params, _meta: { [META.subscriptionId]: msg.id } } } : { ...m, id: msg.id, ...(m.result ? { result: { ...m.result, _meta: { [META.subscriptionId]: msg.id } } } : {}) };
      if (stream) { stream.send(tagged); if (tagged.result) stream.end(); } else waiting.push(tagged);
    };
    const refused = entry.handle({ ...msg, id: inner }, outward);
    if (refused) return json(res, HTTP_OF[refused.error?.code] || 200, { ...refused, id: msg.id });
    stream = events(res, () => entry.handle.unlisten(inner));
    for (const m of waiting) stream.send(m);
    return undefined;
  }

  function legacy(req, res, body, who) {
    const list = Array.isArray(body) ? body : [body];
    if (!list.length || list.length > LIMITS.batch) return json(res, 400, rpcError(-32600, `a batch holds 1 to ${LIMITS.batch} messages`));
    const opening = list.find((m) => m?.method === 'initialize' && m.id !== undefined);
    const given = req.headers['mcp-session-id'];
    let entry;
    const headers = {};
    if (opening) {
      if (list.length > 1) return json(res, 400, rpcError(-32600, 'initialize is sent on its own'));
      refusePerson(who.store, who.agent || clientName(nameIn(opening)));
      room(sessions, LIMITS.sessions);
      const id = crypto.randomUUID();
      entry = { who: who.agent && `${who.store.workspace}/${who.agent}`, stream: null, used: now() };
      entry.handle = createHandler({ store: who.store, agent: who.agent, tools: who.tools, cwd: null, ...(who.agent ? identity(who.store, who.agent) : { session: id }), notify: (m) => entry.stream?.send(m) });
      sessions.set(id, entry);
      headers['Mcp-Session-Id'] = id;
    } else {
      if (given === undefined) {
        const version = req.headers['mcp-protocol-version'];
        // A client that asks for a version nobody here speaks hears which ones there are.
        if (version && ![...PROTOCOL_VERSIONS, ...MODERN_VERSIONS].includes(version)) return json(res, 400, rpcError(-32022, 'Unsupported protocol version', list[0]?.id ?? null, { supported: [...MODERN_VERSIONS, ...PROTOCOL_VERSIONS], requested: version }));
        if (MODERN_VERSIONS.includes(version)) return json(res, 400, rpcError(-32602, `_meta["${META.protocolVersion}"] is required`, list[0]?.id ?? null));
        return json(res, 400, rpcError(-32600, 'no Mcp-Session-Id: send initialize first', list[0]?.id ?? null));
      }
      entry = sessions.get(given);
      if (!entry) return json(res, 404, rpcError(-32600, 'unknown or ended session: send initialize again', list[0]?.id ?? null));
    }
    entry.used = now();
    const answers = list.map((m) => entry.handle(m)).filter(Boolean);
    if (!answers.length) return json(res, 202);
    return json(res, 200, Array.isArray(body) ? answers : answers[0], headers);
  }

  function handle(req, res, url) {
    if (req.method === 'GET' || req.method === 'DELETE') {
      const id = req.headers['mcp-session-id'];
      const entry = id === undefined ? null : sessions.get(id);
      if (!entry) {
        return id === undefined
          ? json(res, 405, rpcError(-32600, 'this is an MCP endpoint: agents POST JSON-RPC messages here'), { Allow: 'POST' })
          : json(res, 404, rpcError(-32600, 'unknown or ended session: send initialize again'));
      }
      if (req.method === 'DELETE') { close(sessions, id); return json(res, 200, {}); }
      entry.stream?.end(); // one stream per session: a new one takes over
      const stream = events(res, () => { if (entry.stream === stream) entry.stream = null; });
      entry.stream = stream;
      entry.used = now();
      return undefined;
    }
    if (req.method !== 'POST') return json(res, 405, rpcError(-32600, `${req.method} is not allowed on /mcp; use POST`), { Allow: 'POST, GET, DELETE' });
    if (!/^application\/json\b/i.test(String(req.headers['content-type']))) return json(res, 415, rpcError(-32600, 'use Content-Type: application/json'));
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > LIMITS.body) { parts.length = 0; return json(res, 413, rpcError(-32600, `the request is too large (max ${LIMITS.body / 1e6} MB)`), { Connection: 'close' }); }
      parts.push(c);
      return undefined;
    });
    req.on('end', () => {
      if (size > LIMITS.body) return;
      let body;
      try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { json(res, 400, rpcError(-32700, 'Parse error')); return; }
      try {
        const who = caller(req, url);
        if (!Array.isArray(body) && isModern(body) && body.jsonrpc === '2.0') modern(req, res, body, who);
        else legacy(req, res, body, who);
      } catch (err) {
        const id = Array.isArray(body) ? null : body?.id ?? null;
        if (err.code === 'CONFLICT') json(res, 403, rpcError(-32600, err.message, id));
        else if (err.code === 'INVALID') json(res, 400, rpcError(-32602, err.message, id));
        else { onError(err); json(res, 500, rpcError(-32603, 'Internal error', id)); }
      }
    });
    return undefined;
  }

  return {
    handle, sweep,
    size: () => ({ sessions: sessions.size, agents: agents.size, streams: streams.size }),
    close: () => {
      clearInterval(sweeper);
      for (const map of [sessions, agents]) for (const key of [...map.keys()]) close(map, key);
      for (const s of [...streams]) s.end();
    },
  };
}

module.exports = { create, headerProblem, decode, LIMITS };
