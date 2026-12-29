'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Store } = require('../src/store');
const gitx = require('../src/git');
const checksx = require('../src/checks');
const { taskDiff, review } = require('../src/diff');
const { start } = require('../src/server');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-diff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test'); git(repo, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(repo, 'a.js'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(repo, 'old name.js'), 'keep\nthis\nfile\nas\nit is\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const store = new Store({ dataDir: path.join(root, 'data') });
  gitx.setRepo(store, { actor: 'you', dir: repo });
  const task = store.createTask({ actor: 'you', title: 'Change', review: true });
  store.claimTask(task.id, { actor: 'codex' });
  const { path: dir } = gitx.createWorktree(store, task.id, { actor: 'codex' });
  return { store, id: task.id, dir, repo };
}

test('diff: shows edits, new files and renames, committed or not', (t) => {
  const { store, id, dir, repo } = setup(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\n2\nthree\n');
  git(dir, 'mv', 'old name.js', 'new.js'); git(dir, 'commit', '-qam', 'work');
  fs.writeFileSync(path.join(dir, 'ünï.js'), 'fresh\n');
  // The target moving on does not show up as a change of this task.
  fs.writeFileSync(path.join(repo, 'later.js'), 'x\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'later');
  const d = taskDiff(store, id);
  assert.deepEqual(d.files.map((f) => [f.file, f.status]), [['a.js', 'changed'], ['new.js', 'renamed'], ['ünï.js', 'added']]);
  assert.equal(d.files[0].patch, '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n');
  assert.equal(d.files[1].from, 'old name.js');
  assert.match(d.files[2].patch, /^@@ -0,0 \+1 @@\n\+fresh\n/);
  assert.deepEqual([d.added, d.removed, d.total], [2, 1, 3]);
  assert.equal(taskDiff(store, id, { stat: true }).files[0].patch, undefined);
  assert.equal(taskDiff(store, id, { file: './a.js' }).files.length, 1);
  assert.throws(() => taskDiff(store, id, { file: '../../etc/passwd' }), /not among the changed files/);
  const other = store.createTask({ actor: 'you', title: 'No worktree' });
  assert.match(taskDiff(store, other.id).note, /no worktree/);
});

test('diff: in review it is the submitted commit, and remarks on lines reach the author', async (t) => {
  const { store, id, dir } = setup(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\n2\nthree\n'); git(dir, 'commit', '-qam', 'work');
  checksx.submit(store, id, { actor: 'codex', summary: 'done', verification: 'read it', reviewer: 'you' });
  fs.writeFileSync(path.join(dir, 'a.js'), 'changed after submitting\n');
  const d = taskDiff(store, id);
  assert.equal(d.commit, git(dir, 'rev-parse', 'HEAD'));
  assert.match(d.files[0].patch, /\+2/);
  assert.throws(() => review(store, id, { actor: 'claude', approve: false, remarks: [{ file: '../x', text: 'a' }] }), /inside the repository/);
  assert.throws(() => review(store, id, { actor: 'claude', approve: false, remarks: [{ file: 'a.js', line: 0, text: 'a' }] }), /line must be/);
  assert.throws(() => review(store, id, { actor: 'claude', approve: false, remarks: [] }), /comment/);
  const { server, url } = await start({ store, dream: false, webhooks: false });
  t.after(() => server.close());
  const shown = await (await fetch(`${url}api/tasks/${id}/diff?stat=true`)).json();
  assert.deepEqual(shown.files, [{ file: 'a.js', status: 'changed', added: 1, removed: 1 }]);
  const res = await fetch(`${url}api/tasks/${id}/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approve: false, remarks: [{ file: 'a.js', line: 2, text: 'Write it out' }] }) });
  assert.equal(res.status, 201);
  const task = store.getTask(id);
  assert.equal(task.status, 'doing');
  assert.equal(task.comments.at(-1).body, '- a.js:2: Write it out\n    | 2');
  assert.match(store.inbox({ actor: 'codex' }).messages.at(-1).body, /a\.js:2: Write it out/);
});
