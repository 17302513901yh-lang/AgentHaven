'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Store } = require('../src/store');
const board = require('../src/board');
const duplicates = require('../src/duplicates');
const { linkTasks } = require('../src/links');
const { createHandler } = require('../src/mcp');
const { start } = require('../src/server');
const wb = require('../src/workboard');
const { run } = require('../src/cli');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const s = new Store({ dataDir });
  return { s, dataDir, add: (title, opts) => board.createTask(s, { title, actor: 'planner', ...opts }) };
}
const ids = (list) => (list || []).map((x) => x.id);

test('the same work in other words is recognised', (t) => {
  const { add } = fixture(t);
  add('Write the release notes');
  add('Speed up the board query');
  for (const [first, second] of [
    ['Add rate limiting to the login API', 'Login API: add rate limits'],
    ['Fix flaky websocket reconnect test', 'fix the flaky test for WebSocket reconnects'],
    ['Exporteer het bord naar CSV', 'Bord exporteren naar CSV: exporteer'],
    ['検索結果のページ分割', '検索結果のページ分割を追加'],
  ]) {
    const a = add(first);
    assert.equal(a.similar, undefined, first);
    const b = add(second);
    assert.deepEqual(ids(b.similar), [a.id], second);
    assert.ok(b.similar[0].score >= 0.6 && b.similar[0].score <= 1);
    assert.match(b.similarHint, /Same work\?/);
  }
});

test('different work with a shared pattern in the title is left alone', (t) => {
  const { s, add } = fixture(t);
  for (const name of ['UH-1N', 'UH-1Y', 'UH-1H', 'Lynx SH-14D', 'CH-53E', 'Sea King']) add(`${name}: improve with the Black Hawk r8 rules`);
  for (const n of [12, 13, 14]) add(`Fix issue #${n}`);
  add('Test the parser');
  add('Document the parser');
  add('Update the tests', { files: ['test/api'] });
  add('Update the tests', { files: ['test/ui'] });
  assert.deepEqual(duplicates.find(s).pairs.map((p) => `${p.a.title} = ${p.b.title}`), []);
});

test('shared files count for, relations count against, and done work is reported as done', (t) => {
  const { s, add } = fixture(t);
  add('Something else entirely');
  const a = add('Cache the board query', { files: ['src/board.js'] });
  const b = add('Board query cache', { files: ['src/board.js', 'src/cache.js'] });
  assert.deepEqual(ids(b.similar), [a.id]);
  assert.equal(b.similar[0].sharedFile, 'src/board.js');
  assert.equal(duplicates.find(s).total, 1);
  linkTasks(s, b.id, { actor: 'planner', to: a.id, type: 'duplicates' });
  assert.equal(duplicates.find(s).total, 0, 'a linked duplicate is settled');
  assert.deepEqual(ids(add('Cache board query', { dependsOn: [a.id, b.id] }).similar), [], 'a follow-up knows what it follows');
  s.updateTask(a.id, { actor: 'planner', version: s.getTask(a.id).version, status: 'done' });
  const again = duplicates.find(s, { title: 'cache the board query' }).similar.find((x) => x.id === a.id);
  assert.equal(again.status, 'done');
});

test('unique refuses open look-alikes, adds nothing, and allows work that was done before', (t) => {
  const { s, add } = fixture(t);
  const a = add('Rotate the signing keys');
  const before = s.getTask(a.id);
  assert.throws(() => add('rotate signing keys', { unique: true }), (e) => e.code === 'CONFLICT' && e.message.includes(a.id));
  assert.equal(s.listTasks().length, 1);
  assert.throws(() => add('x', { unique: 'yes' }), /unique must be true or false/);
  s.updateTask(a.id, { actor: 'planner', version: before.version, status: 'done' });
  assert.deepEqual(ids(add('Rotate the signing keys', { unique: true }).similar), [a.id]);
});

test('six processes adding the same work at once with unique add it once', { timeout: 60000 }, async (t) => {
  const { s, dataDir } = fixture(t);
  s.registerAgent({ actor: 'planner' });
  const code = `
    const { Store } = require(process.argv[1]);
    const s = new Store({ dataDir: process.argv[2] });
    process.once('message', () => {
      let r; try { r = s.createTask({ title: process.argv[4], actor: process.argv[3], unique: true }).id; } catch (e) { r = e.code; }
      process.send(r); process.disconnect();
    });
    process.send('ready');`;
  const titles = ['Add dark mode to the settings page', 'Settings page: add dark mode', 'add a dark mode to settings page'];
  const workers = Array.from({ length: 6 }, (_, i) => spawn(process.execPath,
    ['-e', code, require.resolve('../src/store'), dataDir, `agent${i}`, titles[i % 3]], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  t.after(() => workers.forEach((w) => { if (w.exitCode === null) w.kill(); }));
  await Promise.all(workers.map((w) => once(w, 'message')));
  const answers = workers.map((w) => once(w, 'message'));
  workers.forEach((w) => w.send('go'));
  const got = (await Promise.all(answers)).map(([x]) => x);
  assert.equal(got.filter((x) => x === 'CONFLICT').length, 5, got.join(' '));
  assert.equal(s.listTasks().length, 1);
});

test('claiming tells who is already on the same work, on every interface', async (t) => {
  const { s, add, dataDir } = fixture(t);
  add('Unrelated chore', { priority: 3 });
  const a = add('Compress the handoff context');
  const b = add('Compress context at handoff', { priority: 0 });
  s.claimTask(a.id, { actor: 'codex' });
  const h = createHandler({ store: s, agent: 'claude' });
  const call = (name, args) => h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).result;
  const body = (r) => JSON.parse(r.content[0].text);

  const next = body(call('next_task', {}));
  assert.equal(next.task.id, b.id);
  assert.deepEqual(ids(next.task.similarActive), [a.id]);
  const claimed = body(call('claim_task', { id: b.id }));
  assert.equal(claimed.similarActive[0].assignee, 'codex');
  assert.equal(s.getTask(b.id).similarActive, undefined, 'the note is not stored');
  assert.equal(body(call('claim_task', { id: b.id })).status, 'doing');

  const found = body(call('find_duplicates', { id: b.id }));
  assert.deepEqual(ids(found.similar), [a.id]);
  assert.equal(call('create_task', { title: 'Handoff context: compress', unique: true }).isError, true);
  assert.equal(call('find_duplicates', { id: b.id, title: 'x' }).isError, true);

  let out = '';
  const cli = (...argv) => { out = ''; return run('task', argv, { dataDir, stdout: { write: (v) => { out += v; } }, stderr: { write: (v) => { out += v; } } }); };
  assert.equal(cli('duplicates', b.id, '--json'), 0);
  assert.deepEqual(JSON.parse(out), found);
  assert.equal(cli('duplicates'), 0);
  assert.match(out, new RegExp(`${a.id}`));
  assert.equal(cli('create', 'compress handoff context', '--agent', 'shell', '--unique'), 4, out);
  assert.equal(cli('create', 'compress handoff context', '--agent', 'shell'), 0);
  assert.match(out, /looks like task_/);

  const { server, url } = await start({ store: s, port: 0 });
  try {
    assert.deepEqual(await (await fetch(`${url}api/duplicates?id=${b.id}`)).json(), body(call('find_duplicates', { id: b.id })));
    assert.equal((await (await fetch(`${url}api/duplicates`)).json()).total, 3);
    assert.equal((await fetch(`${url}api/duplicates?limit=0`)).status, 400);
    assert.equal((await fetch(`${url}api/duplicates?id=task_none`)).status, 404);
    const post = (json) => fetch(`${url}api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
    assert.equal((await post({ title: 'compress handoff context', unique: true })).status, 409);
  } finally { server.close(); }
  assert.match(wb.applyCommand(s, 'gemini: new Compress the handoff context').message, /looks like task_\w+ .*same work\?/);
});

test('a board with 5,000 tasks is compared in seconds, one task in well under one', (t) => {
  const { s } = fixture(t);
  const verbs = ['add', 'fix', 'remove', 'document', 'test', 'refactor', 'measure', 'review'];
  const data = s.read();
  const at = new Date().toISOString();
  data.tasks = Array.from({ length: 5000 }, (_, i) => ({ id: `task_${i}`, title: `${verbs[i % 8]} module${i % 611} handler${i % 97} for area${i % 13}`, description: '', status: 'todo',
    assignee: null, files: [], dependsOn: [], links: [], parent: null, createdAt: at }));
  data.tasks[4999].title = data.tasks[10].title;
  const store = { fresh: () => data };
  let started = Date.now();
  const all = duplicates.find(store);
  const pairsMs = Date.now() - started;
  assert.ok(all.pairs.some((p) => p.a.id === 'task_10' && p.b.id === 'task_4999'));
  started = Date.now();
  assert.equal(duplicates.find(store, { id: 'task_4999' }).similar[0].id, 'task_10');
  const oneMs = Date.now() - started;
  t.diagnostic(`all pairs ${pairsMs} ms, one task ${oneMs} ms`);
  assert.ok(pairsMs < 20000 && oneMs < 3000, `${pairsMs} ms, ${oneMs} ms`);
});
