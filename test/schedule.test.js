'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Store, ACTIVE } = require('../src/store');
const { pageTasks, brief } = require('../src/board');
const { schedule } = require('../src/schedule');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const s = new Store({ dataDir });
  const add = (title, opts) => s.createTask({ title, actor: 'owner', ...opts });
  return { s, add, dataDir };
}

test('chain depth breaks priority ties consistently, even across a claimed cursor', t => {
  const { s, add } = fixture(t);
  const old = add('independent');
  const root = add('design', { skills: ['sql'] });
  const a = add('schema', { dependsOn: [root.id] });
  const b = add('query', { dependsOn: [root.id] });
  const leaf = add('validate', { dependsOn: [a.id, b.id] });
  const actor = 'local';
  assert.equal(s.nextTask({ actor }).task.id, old.id);
  s.registerAgent({ actor, skills: ['sql'] });
  assert.equal(brief(s, { actor, markSeen: false }).ready[0].id, root.id);
  const page = pageTasks(s, { actor, ready: true, limit: 1 });
  assert.equal(page.tasks[0].id, root.id);
  const pick = s.nextTask({ actor, claim: true });
  assert.equal(pick.chainLength, 3);
  assert.equal(pick.task.id, root.id);
  assert.equal(pageTasks(s, { actor, ready: true, cursor: page.nextCursor }).tasks[0].id, old.id);
  const chain = s.stats().dependencyChain;
  assert.equal(chain.path[0], root.id);
  assert.equal(chain.path[2], leaf.id);
  assert.equal(chain.length, 3);
  s.updateTask(root.id, { actor, version: pick.task.version, status: 'done' });
  assert.equal(s.stats().dependencyChain.length, 2);
  const urgent = add('urgent', { priority: 0 });
  assert.equal(s.nextTask({ actor }).task.id, urgent.id);
});

test('split edges, cycle fallback and deep graphs', () => {
  const row = (id, dependsOn = []) => ({ id, dependsOn, status: 'todo' });
  const child = { ...row('child'), parent: 'parent' };
  const parent = row('parent');
  assert.deepEqual(schedule([child, parent], ACTIVE).summary.path, ['child', 'parent']);
  child.dependsOn = ['parent'];
  assert.deepEqual(schedule([child, parent], ACTIVE).summary, { length: null, unresolved: 2, path: [] });
  const rows = Array.from({ length: 15000 }, (_, i) => row(String(i), i ? [String(i - 1)] : []));
  const result = schedule(rows, ACTIVE).summary;
  assert.equal(result.length, rows.length);
  assert.equal(result.path.length, 12);
});

test('five processes racing for one root grant one lease', { timeout: 30000 }, async t => {
  const { s, add, dataDir } = fixture(t);
  const root = add('root');
  add('leaf', { dependsOn: [root.id] });
  const code = `
    const { Store } = require(process.argv[1]);
    const s = new Store({dataDir: process.argv[2]});
    process.once('message', () => {
      process.send(s.nextTask({actor: process.argv[3], claim: true}).task?.id || null);
      process.disconnect();
    });
    process.send('ready');
  `;
  const workers = Array.from({ length: 5 }, (_, i) => spawn(process.execPath,
    ['-e', code, require.resolve('../src/store'), dataDir, 'worker' + i], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  t.after(() => workers.forEach(w => { if (w.exitCode === null) w.kill(); }));
  const exits = workers.map(w => once(w, 'exit'));
  await Promise.all(workers.map(w => once(w, 'message')));
  const results = workers.map(w => once(w, 'message'));
  workers.forEach(w => w.send('go'));
  assert.deepEqual((await Promise.all(results)).map(([id]) => id).filter(Boolean), [root.id]);
  for (const [status] of await Promise.all(exits)) assert.equal(status, 0);
  assert.match(s.getTask(root.id).assignee, /^worker/);
});
