'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Store } = require('../src/store');
const { start } = require('../src/server');
const { createHandler, META, MODERN_VERSIONS } = require('../src/mcp');

const NEW = MODERN_VERSIONS[0];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ah-mcp-'));
const metaOf = (name, version = NEW) => ({ [META.protocolVersion]: version, [META.clientInfo]: { name, version: '1.0' }, [META.clientCapabilities]: {} });

async function board(t) {
  const dataDir = tmp();
  const store = new Store({ dataDir });
  const { server, url } = await start({ store, dream: false, webhooks: false });
  t.after(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
  let id = 0;
  // One request of the protocol without sessions, with the headers that repeat the body.
  const call = async (method, params = {}, { query = '?agent=codex', name = 'client', version = NEW, headers = {}, meta = metaOf(name, version) } = {}) => {
    const subject = { 'tools/call': params.name, 'resources/read': params.uri, 'prompts/get': params.name }[method];
    const res = await fetch(`${url}mcp${query}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version, 'Mcp-Method': method, ...(subject ? { 'Mcp-Name': subject } : {}), ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: meta } }) });
    return { status: res.status, body: await res.json() };
  };
  const old = async (body, headers = {}, query = '') => {
    const res = await fetch(`${url}mcp${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, session: res.headers.get('mcp-session-id'), body: text ? JSON.parse(text) : null };
  };
  return { store, url, call, old, server };
}
const result = (r) => JSON.parse(r.body.result.content[0].text);

test('2026-07-28 over HTTP: every request stands on its own, no session', async (t) => {
  const { store, call } = await board(t);
  const found = await call('server/discover');
  assert.equal(found.status, 200);
  assert.equal(found.body.result.resultType, 'complete');
  assert.ok(found.body.result.supportedVersions.includes(NEW));
  assert.equal(found.body.result._meta[META.serverInfo].name, 'agenthaven');
  assert.match(found.body.result.instructions, /You appear on the board as "codex"/);

  const tools = await call('tools/list');
  assert.equal(tools.body.result.cacheScope, 'private');
  assert.equal(typeof tools.body.result.ttlMs, 'number');
  assert.equal(tools.body.result.tools.length, 20);

  const made = result(await call('tools/call', { name: 'create_task', arguments: { title: 'Over HTTP' } }));
  assert.equal(made.createdBy, 'codex');
  const claimed = result(await call('tools/call', { name: 'claim_task', arguments: { id: made.id } }));
  assert.equal(claimed.assignee, 'codex');
  assert.equal(store.getTask(made.id).assignee, 'codex');
  const read = await call('resources/read', { uri: 'agenthaven://board' });
  assert.equal(JSON.parse(read.body.result.contents[0].text).counts.doing, 1);
});

test('2026-07-28 over HTTP: errors carry the code and the status the specification asks for', async (t) => {
  const { call } = await board(t);
  const unsupported = await call('tools/list', {}, { version: '1900-01-01' });
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.body.error.code, -32022);
  assert.ok(unsupported.body.error.data.supported.includes(NEW));
  assert.equal(unsupported.body.error.data.requested, '1900-01-01');

  const missing = await call('tools/list', {}, { meta: { [META.protocolVersion]: NEW } });
  assert.deepEqual([missing.status, missing.body.error.code], [400, -32602]);
  for (const headers of [{ 'Mcp-Method': 'prompts/list' }, { 'MCP-Protocol-Version': '2025-11-25' }]) {
    const r = await call('tools/list', {}, { headers });
    assert.deepEqual([r.status, r.body.error.code], [400, -32020], JSON.stringify(headers));
  }
  const other = await call('tools/call', { name: 'delete_task', arguments: {} }, { headers: { 'Mcp-Name': 'list_tasks' } });
  assert.deepEqual([other.status, other.body.error.code], [400, -32020], 'a proxy that allows list_tasks must not let delete_task through');
  const encoded = await call('tools/call', { name: 'board_summary', arguments: {} }, { headers: { 'Mcp-Name': `=?base64?${Buffer.from('board_summary').toString('base64')}?=` } });
  assert.equal(encoded.status, 200);

  for (const method of ['no/such', 'ping', 'resources/subscribe', 'initialize']) {
    const r = await call(method);
    assert.deepEqual([r.status, r.body.error.code], [404, -32601], method);
  }
  const gone = await call('resources/read', { uri: 'agenthaven://task/task_nope' });
  assert.equal(gone.body.error.code, -32602, 'resource not found moved from -32002');
});

test('an agent over HTTP is never a person', async (t) => {
  const { store, call, old } = await board(t);
  store.registerAgent({ actor: 'you', agent: 'Dana', kind: 'human' });
  const dana = await call('server/discover', {}, { query: '?agent=Dana' });
  assert.equal(dana.status, 403);
  assert.match(dana.body.error.message, /is a person on this board/);
  const old1 = await old({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'Dana' } } });
  assert.equal(old1.status, 403);
  const you = await call('tools/call', { name: 'create_task', arguments: { title: 'x' } }, { query: '?agent=you' });
  assert.equal(result(you).createdBy, 'agent-you');
});

test('the session protocol over HTTP: initialize, tools, notifications, end', async (t) => {
  const { url, old, store } = await board(t);
  const init = await old({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'cursor' } } });
  assert.equal(init.status, 200);
  assert.ok(init.session);
  const h = { 'Mcp-Session-Id': init.session };
  assert.equal((await old({ jsonrpc: '2.0', method: 'notifications/initialized' }, h)).status, 202);

  // The event stream: tools that appear, and a resource that changes.
  const seen = [];
  const stream = http.get(`${url}mcp`, { headers: { ...h, Accept: 'text/event-stream' } }, (res) => { res.setEncoding('utf8'); res.on('data', (d) => { for (const l of d.split('\n')) if (l.startsWith('data: ')) seen.push(JSON.parse(l.slice(6))); }); });
  t.after(() => stream.destroy());
  await new Promise((r) => { stream.on('response', r); });
  await old({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'enable_tools', arguments: { profiles: ['review'] } } }, h);
  for (let i = 0; i < 100 && !seen.length; i += 1) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(seen[0].method, 'notifications/tools/list_changed');

  const second = await old({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'cursor' } } });
  assert.match(second.body.result.instructions, /as "cursor#2"/, 'two sessions without a name in the URL never share claims');

  assert.equal((await fetch(`${url}mcp`, { method: 'DELETE', headers: h })).status, 200);
  assert.equal((await old({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, h)).status, 404, 'an ended session asks for a new initialize');
  assert.equal((await old({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).status, 400);
  assert.equal(store.view().agents.cursor.session, null, 'the name is free again');
});

test('a named agent keeps its name and its claims when it connects again', async (t) => {
  const { old, call } = await board(t);
  const init = () => old({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'whatever' } } }, {}, '?agent=codex');
  assert.match((await init()).body.result.instructions, /as "codex"/);
  assert.match((await init()).body.result.instructions, /as "codex"/, 'a dropped connection does not turn codex into codex#2');
  assert.match((await call('server/discover')).body.result.instructions, /as "codex"/);
});

test('subscriptions/listen streams what was asked for, tagged with the request id', async (t) => {
  const { url, store, call } = await board(t);
  const task = store.createTask({ title: 'Watched', actor: 'you' });
  const seen = [];
  const body = JSON.stringify({ jsonrpc: '2.0', id: 'sub-1', method: 'subscriptions/listen', params: { _meta: metaOf('client'), notifications: { toolsListChanged: true, promptsListChanged: true, resourceSubscriptions: [`agenthaven://task/${task.id}`, 'agenthaven://nope'] } } });
  const req = http.request(`${url}mcp?agent=codex`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': NEW, 'Mcp-Method': 'subscriptions/listen' } });
  const res = await new Promise((r) => { req.on('response', r); req.end(body); });
  res.setEncoding('utf8');
  res.on('data', (d) => { for (const l of d.split('\n')) if (l.startsWith('data: ')) seen.push(JSON.parse(l.slice(6))); });
  const until = async (n) => { for (let i = 0; i < 250 && seen.length < n; i += 1) await new Promise((r) => { setTimeout(r, 20); }); };
  await until(1);
  assert.equal(seen[0].method, 'notifications/subscriptions/acknowledged');
  assert.deepEqual(seen[0].params.notifications, { toolsListChanged: true, resourceSubscriptions: [`agenthaven://task/${task.id}`] }, 'only what is really watched is acknowledged');
  await call('tools/call', { name: 'enable_tools', arguments: { profiles: ['plan'] } });
  await until(2);
  assert.equal(seen[1].method, 'notifications/tools/list_changed');
  store.comment(task.id, { actor: 'you', body: 'news' });
  await until(3);
  assert.deepEqual([seen[2].method, seen[2].params.uri], ['notifications/resources/updated', `agenthaven://task/${task.id}`]);
  for (const m of seen) assert.equal(m.params._meta[META.subscriptionId], 'sub-1');
  req.destroy();
});

test('the MCP endpoint refuses web pages, other content types and other methods', async (t) => {
  const { url } = await board(t);
  const post = (headers, body = '{}') => fetch(`${url}mcp`, { method: 'POST', headers, body });
  assert.equal((await post({ 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await post({ 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ 'Content-Type': 'application/json' }, '{nope')).status, 400);
  assert.equal((await fetch(`${url}mcp`)).status, 405);
  assert.equal((await fetch(`${url}mcp?tools=nope`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })).status, 400);
});

test('2026-07-28 over stdio: the probe, a listen stream and its cancellation', () => {
  const store = new Store({ dataDir: tmp() });
  const out = [];
  const h = createHandler({ store, agent: 'gemini', notify: (m) => out.push(m) });
  const ask = (id, method, params = {}) => h({ jsonrpc: '2.0', id, method, params: { ...params, _meta: metaOf('gemini-cli') } });
  assert.ok(ask(1, 'server/discover').result.supportedVersions.includes('2025-11-25'));
  assert.equal(h({ jsonrpc: '2.0', id: 2, method: 'server/discover' }).error.code, -32602);
  assert.equal(ask(3, 'subscriptions/listen', { notifications: { toolsListChanged: true } }), null);
  assert.equal(out[0].params._meta[META.subscriptionId], 3);
  ask(4, 'tools/call', { name: 'enable_tools', arguments: { profiles: ['code'] } });
  assert.equal(out.length, 2, 'the change goes to the stream and nowhere else');
  h({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } });
  ask(5, 'tools/call', { name: 'enable_tools', arguments: { profiles: ['all'] } });
  assert.equal(out.length, 2);
  assert.equal(h.listening(), 0);
  // The older generation on the same process still works.
  const init = h({ jsonrpc: '2.0', id: 6, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'x' } } }).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.resultType, undefined);
  h.close();
});
