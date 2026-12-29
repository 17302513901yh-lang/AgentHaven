'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const notify = require('../src/notify');

const tmpStore = () => new Store({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ah-notify-')) });
const notesOf = (s, since = 0) => notify.pick(s.events({ since, limit: 500 }).events, notify.forStore(s.read()));

test('notify: questions and messages to a person notify, agent-to-agent traffic does not', () => {
  const s = tmpStore();
  const t = s.createTask({ title: 'Fix login', actor: 'you' });
  s.claimTask(t.id, { actor: 'claude' });
  s.askQuestion(t.id, { actor: 'claude', to: 'codex', question: 'Which branch?' });
  s.askQuestion(t.id, { actor: 'claude', to: 'humans', question: 'May I change the schema?' });
  s.sendMessage({ actor: 'codex', to: 'claude', body: 'main' });
  s.sendMessage({ actor: 'codex', to: 'you', body: 'Tests are flaky on Windows' });
  s.sendMessage({ actor: 'you', to: 'humans', body: 'note to self' });
  const n = notesOf(s);
  assert.equal(n.length, 2);
  assert.equal(n[0].title, 'claude has a question');
  assert.match(n[0].body, /"Fix login": May I change the schema\?/);
  assert.equal(n[0].taskId, t.id);
  assert.equal(n[1].title, 'Message from codex');
  assert.equal(n[1].taskId, null);
});

test('notify: a review notifies only when a person reviews it', () => {
  const s = tmpStore();
  const mine = s.createTask({ title: 'Mine', reviewer: 'you', actor: 'you' });
  const theirs = s.createTask({ title: 'Theirs', reviewer: 'codex', actor: 'you' });
  for (const t of [mine, theirs]) {
    s.claimTask(t.id, { actor: 'claude' });
    s.submitForReview(t.id, { actor: 'claude', summary: 'done', verification: 'npm test' });
  }
  const n = notesOf(s);
  assert.deepEqual(n.map((x) => x.title), ['Review ready']);
  assert.equal(n[0].taskId, mine.id);
});

test('notify: an exceeded budget always notifies, and the cursor keeps it to once', () => {
  const s = tmpStore();
  const t = s.createTask({ title: 'Train model', budget: { tokens: 100 }, actor: 'you' });
  s.claimTask(t.id, { actor: 'claude' });
  s.reportProgress(t.id, { actor: 'claude', progress: 10, usage: { tokens: 500 } });
  const first = notesOf(s);
  assert.equal(first.length, 1);
  assert.equal(first[0].title, 'Budget reached');
  assert.deepEqual(notesOf(s, first[0].seq), []);
});

test('notify: escalations notify, a person\'s own steps never do, long text is clipped', () => {
  const ev = [
    { seq: 1, actor: 'agenthaven', action: 'task.escalated', ref: 'T1', detail: 'ping-pong between two agents' },
    { seq: 2, actor: 'you', action: 'task.escalated', ref: 'T1', detail: 'x' },
    { seq: 3, actor: 'bot', action: 'message.sent', ref: null, detail: { to: 'humans', body: 'a'.repeat(500) } },
    { seq: 4, actor: 'bot', action: 'task.claimed', ref: 'T1', detail: 'x' },
  ];
  const n = notify.pick(ev, { taskOf: (id) => (id === 'T1' ? { id, title: 'Deploy' } : null) });
  assert.equal(n.length, 2);
  assert.equal(n[0].body, '"Deploy": ping-pong between two agents');
  assert.equal(n[1].body.length, 160);
  assert.ok(n[1].body.endsWith('…'));
});

test('notify: the watcher shows each event once, across restarts, and starts quiet on an old board', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-watch-'));
  const stateFile = path.join(dataDir, 'state', 'notify.json');
  const s = new Store({ dataDir });
  const old = s.createTask({ title: 'Old', actor: 'you' });
  s.claimTask(old.id, { actor: 'claude' });
  s.askQuestion(old.id, { actor: 'claude', to: 'humans', question: 'Before the app ran?' });

  const shown = [];
  const badges = [];
  const make = () => notify.createWatcher({ dataDir, stateFile, show: (n) => shown.push(n), setBadge: (b) => badges.push(b) });
  const w = make();
  w.tick();
  assert.deepEqual(shown, [], 'history from before the first start is not replayed');
  assert.equal(badges.at(-1), 1, 'but it does count on the badge');

  const t = s.createTask({ title: 'New', reviewer: 'you', actor: 'you' });
  s.claimTask(t.id, { actor: 'codex' });
  s.submitForReview(t.id, { actor: 'codex', summary: 'ready', verification: 'npm test' });
  w.tick();
  w.tick();
  assert.equal(shown.length, 1);
  assert.deepEqual({ title: shown[0].title, workspace: shown[0].workspace, taskId: shown[0].taskId }, { title: 'Review ready', workspace: 'default', taskId: t.id });
  assert.equal(badges.at(-1), 2);

  make().tick(); // a restart: the saved cursor keeps it from showing again
  assert.equal(shown.length, 1);
});

test('notify: turned off, nothing shows and the badge is 0; a burst is summed up', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-watch-'));
  const s = new Store({ dataDir });
  const shown = [];
  let badge = null;
  const w = notify.createWatcher({ dataDir, stateFile: path.join(dataDir, 'state', 'n.json'), show: (n) => shown.push(n), setBadge: (b) => { badge = b; } });
  w.tick();
  w.setEnabled(false);
  s.sendMessage({ actor: 'codex', to: 'humans', body: 'one' });
  w.tick();
  assert.deepEqual(shown, []);
  assert.equal(badge, 0);
  w.setEnabled(true);
  for (let i = 0; i < 5; i++) s.sendMessage({ actor: 'codex', to: 'humans', body: `m${i}` });
  w.tick();
  assert.equal(shown.length, 4);
  assert.equal(shown[3].title, '2 more things need you');
});

test('notify: a review nobody was found for, protected files and a stopped landing queue reach a person', () => {
  const s = tmpStore();
  const t = s.createTask({ title: 'Orphan', review: true, actor: 'you' });
  s.claimTask(t.id, { actor: 'claude' });
  s.submitForReview(t.id, { actor: 'claude', summary: 'done', verification: 'npm test' });
  assert.equal(s.getTask(t.id).reviewer, null);
  s.withLock((d) => Store.log(d, 'agenthaven', 'landing.stopped', s.workspace, 'the checks fail on main'));
  s.withLock((d) => Store.log(d, 'claude', 'run.failed', t.id, 'failed: the check keeps failing'));
  const notes = notesOf(s);
  assert.deepEqual(notes.map((x) => x.title), ['Review ready', 'The landing queue stopped', 'An agent gave up']);
  assert.equal(notes[2].taskId, t.id);
  const pick = (task) => notify.pick([{ seq: 1, actor: 'claude', action: 'task.review_requested', ref: 't', detail: 'x' }], { taskOf: () => ({ id: 't', title: 'T', ...task }) }).length;
  assert.equal(pick({ reviewer: 'codex' }), 0);
  assert.equal(pick({ reviewer: 'codex', protectedTouched: ['test/a.js'] }), 1);
});

test('notify: one interruption per task, and the badge is the number the dashboard shows', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-watch-'));
  const s = new Store({ dataDir });
  const shown = [];
  let badge = null;
  const w = notify.createWatcher({ dataDir, stateFile: path.join(dataDir, 'state', 'n.json'), show: (n) => shown.push(n.title), setBadge: (b) => { badge = b; } });
  s.registerAgent({ actor: 'claude' });
  w.tick();
  const t = s.createTask({ title: 'Busy', actor: 'you' });
  s.claimTask(t.id, { actor: 'claude' });
  s.askQuestion(t.id, { actor: 'claude', to: 'humans', question: 'One?' });
  s.withLock((d) => Store.escalate(d, d.tasks[0], 'too many handoffs'));
  s.sendMessage({ actor: 'claude', to: 'you', body: 'hello' });
  w.tick();
  assert.deepEqual(shown, ['A task needs a decision', 'Message from claude']);
  assert.equal(badge, require('../src/decisions').decisions(s).total);
  assert.equal(badge, 1);
});
