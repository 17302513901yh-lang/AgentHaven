'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { timeline } = require('../src/timeline');
const { report } = require('../src/performance');
const { createHandler } = require('../src/mcp');
const { start } = require('../src/server');
const cli = require('../src/cli-extra');

function board(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return new Store({ dataDir });
}

test('one task step by step: who, what and what came of it', (t) => {
  const s = board(t);
  const { id } = s.createTask({ actor: 'you', title: 'Login page', review: true });
  s.claimTask(id, { actor: 'ada' });
  s.reportProgress(id, { actor: 'ada', progress: 40, message: 'form works' });
  s.handoff(id, { actor: 'ada', to: 'bob', summary: 'styling left' });
  s.submitForReview(id, { actor: 'bob', summary: 'ready', verification: 'npm test: pass' });
  s.reviewTask(id, { actor: 'you', approve: false, comment: 'contrast too low' });
  s.submitForReview(id, { actor: 'bob', summary: 'fixed', verification: 'npm test: pass' });
  s.reviewTask(id, { actor: 'you', approve: true });
  const r = timeline(s, { task: id });
  assert.deepEqual(r.steps.map((x) => [x.who, x.what, x.detail]), [
    ['you', 'created', ''], ['ada', 'claimed', ''], ['ada', 'reported progress', '40% · form works'], ['ada', 'handed over', 'to bob: styling left'],
    ['bob', 'asked for review', 'ready'], ['you', 'sent back', 'contrast too low'], ['bob', 'asked for review', 'fixed'], ['you', 'approved', ''], ['you', 'done', '']]);
  assert.deepEqual(r.workers, ['ada', 'bob']);
  assert.equal(r.task.reviewedBy, 'you');
  assert.equal(r.missingBefore, null);
  assert.throws(() => timeline(s, { task: 'task_none' }), { code: 'NOT_FOUND' });
});

test('the board: spans per agent, with work that is still going on', (t) => {
  const s = board(t);
  const a = s.createTask({ actor: 'you', title: 'A' });
  const b = s.createTask({ actor: 'you', title: 'B' });
  s.claimTask(a.id, { actor: 'ada' });
  s.handoff(a.id, { actor: 'ada', to: 'bob', summary: 'x' });
  s.updateTask(a.id, { actor: 'bob', version: s.getTask(a.id).version, status: 'done' });
  s.claimTask(b.id, { actor: 'ada' });
  const r = timeline(s);
  assert.deepEqual(r.spans.map((x) => [x.agent, x.title, x.how, x.to === null]), [['ada', 'A', 'passed on', false], ['bob', 'A', 'clean', false], ['ada', 'B', 'busy', true]]);
  assert.deepEqual(r.agents, ['ada', 'bob']);
  assert.equal(timeline(s, { agent: 'bob' }).total, 1);
  assert.equal(timeline(s, { limit: 1 }).spans[0].title, 'B', 'the newest are kept');
  assert.equal(timeline(s, { since: '2999-01-01T00:00:00Z' }).total, 0);
  assert.throws(() => timeline(s, { since: 'yesterday' }), /since/);
  assert.equal(report(s).agents.find((x) => x.agent === 'ada').results, 0, 'unfinished work is not judged');
});

test('it says when the log no longer reaches back', (t) => {
  const s = board(t);
  const { id } = s.createTask({ actor: 'you', title: 'Old' });
  s.claimTask(id, { actor: 'ada' });
  s.comment(id, { actor: 'ada', body: 'still here' });
  s.withLock((d) => { d.log.splice(0, 2); });
  assert.ok(timeline(s, { task: id }).missingBefore);
  assert.ok(timeline(s).missingBefore);
});

test('the same answer on MCP, HTTP and the CLI', async (t) => {
  const s = board(t);
  const { id } = s.createTask({ actor: 'you', title: 'A' });
  s.claimTask(id, { actor: 'ada' });
  const want = timeline(s, { task: id });
  const h = createHandler({ store: s, agent: 'lead' });
  const call = (args) => JSON.parse(h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'timeline', arguments: args } }).result.content[0].text);
  assert.deepEqual(call({ task: id }), want);
  assert.deepEqual(cli.run('timeline', [id], { store: () => s }), want);
  const { server, url } = await start({ store: s, port: 0 });
  try {
    assert.deepEqual(await (await fetch(`${url}api/timeline?task=${id}`)).json(), want);
    assert.equal((await (await fetch(`${url}api/timeline`)).json()).spans.length, 1);
  } finally { server.close(); }
});
