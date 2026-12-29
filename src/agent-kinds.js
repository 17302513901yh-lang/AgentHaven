'use strict';
// How to start each vendor's command-line agent without a person at the
// keyboard, and how to read what it prints. One entry per program; anything
// else runs through a command of your own (`custom`).
//
// `args` gets { mode, model, session, resume, mcp, promptFile, prompt, budgetUsd }.
// - mode: `edit` changes files in its folder, `full` also runs any command
//   without asking, `read` only looks (a reviewer).
// - The prompt goes in through standard input unless `input` says otherwise.
// - `newSession: true`: the program takes a session id we choose, so a run can
//   be continued even when it was cut off before it printed one.
//
// Tried with the real program, first turn and continued turn: claude, codex,
// gemini, qwen, opencode, kilo, vibe, crush. The others follow the vendor's
// documentation; docs/guides/agents.md says so too.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MODES = ['edit', 'full'];
const ASK = 'Do the work described on standard input.';
const model = (o, flag = '--model') => (o.model ? [flag, o.model] : []);
const pick = (mode, read, edit, full) => ({ read, edit, full })[mode];

const KINDS = {
  claude: { label: 'Claude Code', vendor: 'Anthropic', bins: ['claude'], newSession: true, mcp: true, wholeCost: true,
    args: (o) => ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', pick(o.mode, 'dontAsk', 'acceptEdits', 'bypassPermissions'), ...model(o),
      ...(o.mcp ? ['--mcp-config', o.mcp, '--allowedTools', 'mcp__agenthaven'] : []), ...(o.budgetUsd ? ['--max-budget-usd', String(o.budgetUsd)] : []),
      ...(o.resume ? ['--resume', o.session] : ['--session-id', o.session])] },
  codex: { label: 'Codex', vendor: 'OpenAI', bins: ['codex'],
    args: (o) => ['exec', '--json', '--sandbox', pick(o.mode, 'read-only', 'workspace-write', 'danger-full-access'), ...model(o), ...(o.resume ? ['resume', o.session, '-'] : ['-'])] },
  gemini: { label: 'Gemini CLI', vendor: 'Google', bins: ['gemini'], newSession: true,
    args: (o) => ['-p', ASK, '--output-format', 'stream-json', '--skip-trust', '--approval-mode', pick(o.mode, 'plan', 'auto_edit', 'yolo'), ...model(o), ...(o.resume ? ['--resume', 'latest'] : ['--session-id', o.session])] }, // resumes by place in the list; the worktree has only this run's sessions
  qwen: { label: 'Qwen Code', vendor: 'Alibaba', bins: ['qwen'], newSession: true, mcp: true,
    args: (o) => [ASK, '--output-format', 'stream-json', '--approval-mode', pick(o.mode, 'plan', 'auto-edit', 'yolo'), ...model(o), ...(o.mcp ? ['--mcp-config', o.mcp] : []), ...(o.resume ? ['--resume', o.session] : ['--session-id', o.session])] },
  opencode: { label: 'OpenCode', vendor: 'open source', bins: ['opencode'],
    args: (o) => ['run', '--format', 'json', '--dir', o.dir, ...(o.mode === 'full' ? ['--auto'] : []), ...(o.mode === 'read' ? ['--agent', 'plan'] : []), ...model(o), ...(o.resume ? ['--session', o.session] : [])] },
  kilo: { label: 'Kilo Code', vendor: 'open source', bins: ['kilo', 'kilocode'],
    args: (o) => ['run', '--format', 'json', '--dir', o.dir, ...(o.mode === 'full' ? ['--auto'] : []), ...(o.mode === 'read' ? ['--agent', 'plan'] : []), ...model(o), ...(o.resume ? ['--session', o.session] : [])] },
  copilot: { label: 'GitHub Copilot CLI', vendor: 'GitHub', bins: ['copilot'], newSession: true, mcp: true,
    args: (o) => ['-p', ASK, '--output-format', 'json', '--no-ask-user', ...(o.mode === 'full' ? ['--allow-all-tools'] : []), ...(o.mode === 'edit' ? ['--allow-tool=write'] : []), ...model(o),
      ...(o.mcp ? ['--allow-tool=agenthaven', '--additional-mcp-config', `@${o.mcp}`] : []), `--session-id=${o.session}`] },
  cursor: { label: 'Cursor CLI', vendor: 'Cursor', bins: ['cursor-agent'], input: 'argument',
    args: (o) => ['-p', '--output-format', 'stream-json', '--trust', ...(o.mode === 'read' ? ['--mode', 'plan'] : ['--force']), ...model(o), ...(o.resume ? [`--resume=${o.session}`] : []), o.prompt] },
  vibe: { label: 'Mistral Vibe', vendor: 'Mistral', bins: ['vibe'], newSession: true, input: 'file',
    args: (o) => ['--prompt-file', o.promptFile, '--output', 'streaming', '--trust', '--approval-policy', pick(o.mode, 'ask', 'accept-edits', 'auto-approve'), ...model(o), ...(o.resume ? ['--resume', o.session] : ['--session-id', o.session])] },
  goose: { label: 'Goose', vendor: 'open source', bins: ['goose'], newSession: true, env: () => ({ GOOSE_MODE: 'auto' }),
    args: (o) => ['run', '--instructions', '-', '--output-format', 'stream-json', '--name', o.session, ...(o.resume ? ['--resume'] : []), ...model(o)] },
  amp: { label: 'Amp', vendor: 'Amp', bins: ['amp'],
    args: (o) => [...(o.resume ? ['threads', 'continue', o.session] : []), '--execute', '--stream-json', ...model(o)] },
  crush: { label: 'Crush', vendor: 'Charm', bins: ['crush'], folderSession: true,
    args: (o) => ['run', '--quiet', ...(o.resume ? ['--continue'] : []), ...model(o)] },
  cline: { label: 'Cline CLI', vendor: 'Cline', bins: ['cline'], input: 'argument',
    args: (o) => ['--json', ...(o.mode === 'read' ? ['--plan'] : ['--auto-approve', 'true']), ...model(o), ...(o.resume ? ['--id', o.session] : []), o.prompt] },
  aider: { label: 'Aider', vendor: 'open source', bins: ['aider'], input: 'file', folderSession: true, litter: ['.aider*'],
    args: (o) => ['--message-file', o.promptFile, '--yes-always', '--no-stream', '--no-pretty', '--no-check-update', '--no-show-release-notes', '--no-auto-commits', '--no-gitignore', '--no-suggest-shell-commands', '--analytics-disable',
      ...(o.mode === 'read' ? ['--dry-run'] : []), ...(o.resume ? ['--restore-chat-history'] : []), ...model(o)] },
  grok: { label: 'Grok CLI', vendor: 'xAI', bins: ['grok'], newSession: true, input: 'argument',
    args: (o) => ['-p', o.prompt, '--output-format', 'streaming-json', '--no-auto-update', ...(o.mode === 'read' ? [] : ['--always-approve']), ...model(o), ...(o.resume ? ['--resume', o.session] : ['--session-id', o.session])] },
};

// ---- your own command ------------------------------------------------------

// Splits a command line into words: spaces separate, quotes keep together. No
// shell reads it, so nothing in it expands.
function words(line) {
  const out = [];
  let cur = null;
  let quote = null;
  for (const c of String(line)) {
    if (quote) { if (c === quote) quote = null; else cur += c; } else if (c === '"' || c === "'") { quote = c; cur ??= ''; } else if (/\s/.test(c)) { if (cur !== null) { out.push(cur); cur = null; } } else cur = (cur ?? '') + c;
  }
  if (quote) throw Object.assign(new Error(`the command has an opening ${quote} without a closing one`), { code: 'INVALID' });
  if (cur !== null) out.push(cur);
  return out;
}

const PLACE = /\{(prompt_file|prompt|model|session|mode|dir)\}/g;
function customKind(command) {
  const [bin, ...rest] = words(command);
  const uses = (name) => rest.some((w) => w.includes(`{${name}}`));
  return { label: bin, vendor: '', bins: [bin], newSession: uses('session'), input: uses('prompt') ? 'argument' : uses('prompt_file') ? 'file' : 'stdin', folderSession: false,
    args: (o) => rest.map((w) => w.replace(PLACE, (_, name) => String({ prompt_file: o.promptFile, prompt: o.prompt, model: o.model, session: o.session, mode: o.mode, dir: o.dir }[name] ?? ''))) };
}
const kindOf = (agent) => (agent.kind === 'custom' ? customKind(agent.command) : KINDS[agent.kind]);

// ---- finding the program -----------------------------------------------------

// Apps started from a dock or a start menu get a short PATH, so the places
// where these programs are usually installed are searched too.
function searchPath(env = process.env, home = os.homedir(), platform = process.platform) {
  const own = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const extra = platform === 'win32'
    ? [env.APPDATA && path.join(env.APPDATA, 'npm'), path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm')]
    : ['/usr/local/bin', '/opt/homebrew/bin', '.local/bin', '.npm-global/bin', '.bun/bin', '.volta/bin', '.cargo/bin', '.opencode/bin', 'go/bin'].map((p) => (p.startsWith('/') ? p : path.join(home, p)));
  return [...new Set([...own, ...extra.filter(Boolean)])];
}

function find(bin, { env = process.env, platform = process.platform, home } = {}) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  const names = platform === 'win32' && !/\.(exe|cmd|bat|com)$/i.test(bin) ? exts.map((e) => bin + e) : [bin];
  const places = /[\\/]/.test(bin) ? [''] : searchPath(env, home, platform);
  for (const dir of places) {
    for (const name of names) {
      const file = dir ? path.join(dir, name) : path.resolve(name);
      try { if (!fs.statSync(file).isFile()) continue; if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK); return file; } catch { /* not here */ }
    }
  }
  return null;
}
const locate = (agent, opts) => { for (const bin of kindOf(agent).bins) { const file = find(bin, opts); if (file) return file; } return null; };

// A `.cmd` shim (npm on Windows) only starts through cmd.exe. Every word is
// quoted, and characters cmd.exe would act on inside quotes are taken out.
function commandLine(file, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args, options: {} };
  const q = (w) => `"${String(w).replace(/[\r\n]+/g, ' ').replace(/["%!]/g, "'")}"`;
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[file, ...args].map(q).join(' ')}"`], options: { windowsVerbatimArguments: true } };
}

// ---- reading the output --------------------------------------------------------

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const str = (v) => (typeof v === 'string' ? v : '');
const first = (...list) => list.find((v) => typeof v === 'string' && v) || '';
// What a tool call was about, in a few words: its command, file or query.
function about(input) {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const v = first(input.command, input.cmd, input.file_path, input.filePath, input.path, input.absolute_path, input.pattern, input.query, input.url, input.description, input.prompt);
  return v || (Array.isArray(input.command) ? input.command.join(' ') : '');
}
// New tokens: what was read from a cache is not counted.
function tokensOf(u) {
  if (!u || typeof u !== 'object') return 0;
  const cached = num(u.cached_input_tokens) || num(u.cached);
  const input = num(u.input_tokens) || num(u.inputTokens) || num(u.prompt_tokens) || num(u.input);
  const output = num(u.output_tokens) || num(u.outputTokens) || num(u.completion_tokens) || num(u.output);
  return Math.max(0, input - cached) + num(u.cache_creation_input_tokens) + num(u.cacheWriteTokens) + num(u.cache?.write) + output + num(u.reasoning) || num(u.total_tokens);
}
const messageText = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c?.type === 'text' || c?.type === 'output_text').map((c) => str(c.text)).join('') : '');

// One line of output as events: { type: text|tool|error|info, text, part? }, plus
// `session`, `tokens` (to add up), `cost` and `final` when the line carries them.
// The programs print different JSON; this reads all their shapes, and plain text.
function readLine(line) {
  const out = { events: [] };
  const text = line.trimEnd();
  if (!text.trim()) return out;
  let j = null;
  if (text.trimStart().startsWith('{')) { try { j = JSON.parse(text); } catch { /* plain text that starts with a brace */ } }
  if (!j || typeof j !== 'object') { out.events.push({ type: 'text', text, line: true }); return out; }
  const type = str(j.type);
  const data = j.data && typeof j.data === 'object' ? j.data : {};
  const push = (t, s, more) => { if (s) out.events.push({ type: t, text: s, ...more }); };
  const tool = (name, input) => push('tool', [name, about(input)].filter(Boolean).join(': '));
  out.session = first(j.session_id, j.sessionId, j.sessionID, j.thread_id, j.threadID, data.sessionId) || undefined;

  if (type === 'result') { // Claude Code, Qwen Code, Cursor, Amp, Gemini CLI, Copilot
    if (typeof j.result === 'string') out.final = j.result;
    const u = j.usage || j.stats;
    out.tokens = tokensOf(u);
    if (typeof j.total_cost_usd === 'number') out.cost = num(j.total_cost_usd);
    if (j.is_error || j.status === 'error' || (typeof j.exitCode === 'number' && j.exitCode)) out.error = first(j.error?.message, j.error, j.result, Array.isArray(j.errors) ? j.errors.map((e) => e?.message || e).join('; ') : '', j.subtype, 'the agent reported an error');
    return out;
  }
  if (type === 'assistant' || (type === 'message' && (j.message?.role === 'assistant' || j.role === 'assistant'))) {
    const content = j.message?.content ?? j.content;
    push('text', messageText(content), j.delta ? { part: true } : undefined);
    for (const c of Array.isArray(content) ? content : []) {
      if (c?.type === 'tool_use') tool(c.name, c.input);
      else if (c?.type === 'toolRequest') tool(c.toolCall?.value?.name || 'tool', c.toolCall?.value?.arguments);
    }
    return out;
  }
  if (type === 'item.completed' || type === 'item.started') { // Codex
    const i = j.item || {};
    if (type === 'item.started' && i.type !== 'command_execution') return out;
    if (type === 'item.completed' && i.type === 'command_execution') { if (i.exit_code) push('info', `exit ${i.exit_code}`); return out; }
    if (i.type === 'agent_message') push('text', str(i.text));
    else if (i.type === 'command_execution') tool('run', i.command);
    else if (i.type === 'file_change') tool('edit', (i.changes || []).map((c) => c.path).join(', '));
    else if (i.type === 'mcp_tool_call') tool(`${i.server}.${i.tool}`, i.arguments);
    else if (i.type === 'web_search') tool('search', i.query);
    else if (i.type === 'error') push('error', str(i.message));
    return out;
  }
  if (type === 'turn.completed') { out.tokens = tokensOf(j.usage); return out; }
  if (type === 'turn.failed') { out.error = first(j.error?.message, 'the turn failed'); push('error', out.error); return out; }
  if (type === 'text' && j.part) { push('text', str(j.part.text)); return out; } // OpenCode, Kilo
  if (type === 'tool_use' && j.part) { tool(j.part.tool, j.part.state?.input); return out; }
  if (type === 'step_finish' && j.part) { out.tokens = tokensOf(j.part.tokens); out.costPart = num(j.part.cost); return out; }
  if (type === 'tool_use') { tool(j.tool_name || j.name, j.parameters || j.input); return out; } // Gemini CLI
  if (type === 'tool_call' && j.subtype !== 'completed') { // Cursor
    const [name, call] = Object.entries(j.tool_call || {})[0] || ['tool', {}];
    tool(name.replace(/ToolCall$/, ''), call?.args);
    return out;
  }
  if (type === 'assistant.message') { push('text', str(data.content)); return out; } // Copilot
  if (type === 'tool.execution_start') { tool(data.toolName, data.arguments); return out; }
  if (type === 'session.error') { out.error = first(data.message, 'the session failed'); push('error', out.error); return out; }
  if (type === 'complete') { out.tokens = num(j.total_tokens); return out; } // Goose
  if (type === 'error') {
    const why = first(j.message, j.error?.data?.message, j.error?.message, j.error?.name, typeof j.error === 'string' ? j.error : '', 'error');
    push('error', why);
    if (j.error || j.severity === 'error') out.error = why;
    return out;
  }
  if (type === 'say' && (j.say === 'text' || j.say === 'completion_result')) push('text', str(j.text)); // Cline
  else if (j.role === 'assistant') push('text', messageText(j.content)); // Vibe
  else if (type === 'text' || type === 'content') push('text', first(j.text, j.content), { part: true });
  else if (!type && typeof j.response === 'string') out.final = j.response;
  return out;
}

// The line an agent ends with: AGENTHAVEN {"status":"done", ...}. The last one counts.
function reportOf(text) {
  const all = [...String(text || '').matchAll(/AGENTHAVEN\s*:?\s*(?=\{)/g)];
  for (const m of all.reverse()) {
    const from = m.index + m[0].length;
    // The object ends where its braces close; what follows (a code fence, a full stop) is not part of it.
    let depth = 0;
    let quoted = false;
    for (let i = from; i < text.length && i < from + 20000; i++) {
      const c = text[i];
      if (quoted) { if (c === '\\') i += 1; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === '{') depth += 1;
      else if (c === '}' && (depth -= 1) === 0) {
        try { const v = JSON.parse(text.slice(from, i + 1)); if (v && typeof v === 'object') return v; } catch { /* not valid: look at the one before */ }
        break;
      }
    }
  }
  return null;
}

module.exports = { KINDS, MODES, kindOf, customKind, words, find, locate, searchPath, commandLine, readLine, reportOf, newSession: () => crypto.randomUUID() };
