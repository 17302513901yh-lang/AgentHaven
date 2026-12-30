'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Store } = require('../src/store');
const { reserve } = require('../src/reservations');
const pkg = require('../package.json');

const root = path.join(__dirname, '..');
const builder = path.join(root, 'scripts', 'gemini-extension.js');

function stageExtension(folder, cwd) {
  return spawnSync(process.execPath, [builder, folder], { cwd, encoding: 'utf8', timeout: 10000 });
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-gemini-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'board');
  const project = path.join(dir, 'workspace with spaces');
  fs.mkdirSync(project);
  const extension = path.join(dir, 'extension with spaces');
  const build = stageExtension(extension, project);
  assert.equal(build.status, 0, build.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'gemini-extension.json'), 'utf8'));
  const hookConfig = JSON.parse(fs.readFileSync(path.join(extension, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const projectFile = (file) => file.replace('${extensionPath}', extension);
  const s = new Store({ dataDir });
  const env = { ...process.env, AGENTHAVEN_HOME: dataDir, AGENTHAVEN_WORKSPACE: 'default', GEMINI_PROJECT_DIR: project };
  const hook = (event, input = '') => {
    // The installed extension executes this hook command (with path substitution).
    // Use argv here to test it portably even on Windows.
    const command = hookConfig[event][0].hooks[0].command;
    const match = /^node "([^"]+)" hook ([\w-]+) --agent ([\w-]+)$/.exec(command);
    assert.ok(match, `Unexpected hook command: ${command}`);
    const res = spawnSync(process.execPath, [projectFile(match[1]), 'hook', match[2], '--agent', match[3]], {
      input: typeof input === 'string' ? input : JSON.stringify({ cwd: project, hook_event_name: event, ...input }),
      cwd: project, env, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  return { s, project, env, hook, extension, manifest, hookConfig, projectFile };
}

test('Gemini extension manifest, context and MCP tool discovery', (t) => {
  const { project, env, extension, manifest, hookConfig, projectFile } = fixture(t);
  assert.equal(fs.existsSync(path.join(root, 'hooks', 'hooks.json')), false, 'Claude Code must not load Gemini hooks');
  assert.equal(fs.existsSync(path.join(root, 'gemini-extension.json')), false, 'the repository is not a Gemini extension root');
  assert.deepEqual(fs.readdirSync(extension).sort(), [
    'GEMINI.md', 'LICENSE', 'bin', 'gemini-extension.json', 'hooks', 'package.json', 'src', 'ui',
  ].sort());
  assert.deepEqual(fs.readFileSync(path.join(extension, 'LICENSE')), fs.readFileSync(path.join(root, 'LICENSE')));
  assert.deepEqual(fs.readFileSync(path.join(extension, 'package.json')), fs.readFileSync(path.join(root, 'package.json')));
  assert.equal(manifest.name, 'agenthaven');
  assert.equal(manifest.version, pkg.version);
  assert.ok(fs.readFileSync(path.join(extension, manifest.contextFileName), 'utf8').includes('claim=true'));
  const server = manifest.mcpServers.agenthaven;
  assert.equal(server.command, 'node');
  assert.deepEqual(server.args.slice(1), ['mcp', '--agent', 'gemini-cli']);
  assert.deepEqual(Object.keys(hookConfig), ['SessionStart', 'BeforeTool', 'AfterAgent']);
  const matcher = new RegExp(hookConfig.BeforeTool[0].matcher);
  assert.ok(matcher.test('write_file') && matcher.test('replace') && !matcher.test('read_file'));
  const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const res = spawnSync(process.execPath, server.args.map(projectFile), {
    input: [rpc(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'gemini-cli' } }), rpc(2, 'tools/list', {})].join('\n') + '\n',
    cwd: project, env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(res.status, 0, res.stderr);
  const responses = res.stdout.trim().split('\n').map(JSON.parse);
  assert.ok(responses.find((r) => r.id === 2).result.tools.some((tool) => tool.name === 'next_task'));
});

test('Gemini extension builder rejects existing and nested source destinations', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-gemini-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const existing = path.join(dir, 'existing');
  fs.mkdirSync(existing);
  const sentinel = path.join(existing, 'keep.txt');
  fs.writeFileSync(sentinel, 'unchanged');
  const build = stageExtension(existing, dir);
  assert.notEqual(build.status, 0);
  assert.deepEqual(fs.readdirSync(existing), ['keep.txt']);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'unchanged');

  const nested = path.join(root, 'src', path.basename(dir));
  assert.notEqual(stageExtension(nested, dir).status, 0);
  assert.equal(fs.existsSync(nested), false);
});

test('Gemini BeforeTool refuses both write tools on another agent claim and reservation', (t) => {
  const { s, project, hook } = fixture(t);
  const task = s.createTask({ title: 'Payments', files: ['src/payments/'], actor: 'you' });
  s.claimTask(task.id, { actor: 'codex' });
  reserve(s, { actor: 'codex', paths: ['reserved.js'], ttlMinutes: 10 });
  const own = s.createTask({ title: 'Docs', files: ['docs/'], actor: 'you' });
  s.claimTask(own.id, { actor: 'gemini-cli' });
  const edit = (tool_name, file_path) => hook('BeforeTool', { tool_name, tool_input: { file_path } });
  for (const tool of ['write_file', 'replace']) {
    const denied = edit(tool, path.join(project, 'src/payments/retry.js'));
    assert.equal(denied.decision, 'deny');
    assert.match(denied.reason, /codex is working on src\/payments/);
    assert.deepEqual(Object.keys(denied), ['decision', 'reason'], 'Gemini, not Claude, envelope');
  }
  assert.match(edit('replace', 'reserved.js').reason, /codex reserved/);
  assert.deepEqual(edit('read_file', 'src/payments/retry.js'), {});
  assert.deepEqual(edit('write_file', 'src/free.js'), {});
  assert.deepEqual(edit('replace', 'docs/guide.md'), {});
  assert.deepEqual(edit('replace', path.join(project, '..', 'outside.js')), {});
  s.updateTask(task.id, { actor: 'codex', version: s.getTask(task.id).version, status: 'done' });
  assert.deepEqual(edit('replace', 'src/payments/retry.js'), {});
});

test('Gemini context and progress hooks reuse board rules and fail open', (t) => {
  const { s, hook } = fixture(t);
  s.setGoal({ actor: 'you', text: 'Ship checkout' });
  const mine = s.createTask({ title: 'My task', actor: 'you' });
  s.claimTask(mine.id, { actor: 'gemini-cli' });
  const brief = hook('SessionStart', { source: 'startup' }).hookSpecificOutput.additionalContext;
  assert.match(brief, /Goal: Ship checkout/);
  assert.match(brief, /You hold: .*My task/);
  assert.doesNotMatch(brief, /\/agenthaven:/, 'Claude slash commands are not advertised');
  assert.deepEqual(hook('AfterAgent', { stop_hook_active: false }), {}, 'fresh lease');
  s.withLock((d) => { d.tasks.find((x) => x.id === mine.id).leaseUntil = new Date(Date.now() + 5 * 60000).toISOString(); });
  const nudge = hook('AfterAgent', { stop_hook_active: false });
  assert.equal(nudge.decision, 'deny');
  assert.match(nudge.reason, /report_progress.*handoff_task/);
  assert.deepEqual(hook('AfterAgent', { stop_hook_active: true }), {}, 'retry never loops');
  for (const event of ['SessionStart', 'BeforeTool', 'AfterAgent']) assert.deepEqual(hook(event, 'not json'), {});
});

test('an agent that AgentHaven started goes by the name of its run in every editor hook', (t) => {
  const { s, project, env } = fixture(t);
  const own = s.createTask({ title: 'Payments', files: ['src/payments/'], actor: 'you' });
  s.claimTask(own.id, { actor: 'gemini' });
  const other = s.createTask({ title: 'Docs', files: ['docs/'], actor: 'you' });
  s.claimTask(other.id, { actor: 'codex' });
  const hook = (event, name, input) => spawnSync(process.execPath, [path.join(root, 'bin', 'agenthaven.js'), 'hook', event, '--agent', name], {
    input: JSON.stringify({ cwd: project, ...input }), cwd: project, encoding: 'utf8', timeout: 10000,
    env: { ...env, AGENTHAVEN_RUN: 'run_1', AGENTHAVEN_AGENT: 'gemini' },
  }).stdout.trim();
  for (const [event, name, tool] of [['gemini-before-tool', 'gemini-cli', 'replace'], ['pre-tool-use', 'claude-code', 'Edit']]) {
    const edit = (file) => hook(event, name, { tool_name: tool, tool_input: { file_path: file } });
    assert.doesNotMatch(edit('src/payments/retry.js'), /deny/, 'its own files');
    assert.match(edit('docs/guide.md'), /deny.*codex is working on docs/);
  }
  assert.equal(hook('gemini-session-start', 'gemini-cli', {}), '{}', 'the run already has its task');
  assert.equal(hook('session-start', 'claude-code', {}), '');
});
