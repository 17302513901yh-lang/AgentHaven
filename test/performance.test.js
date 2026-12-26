'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const archive = require('../src/archive');
const { reserve } = require('../src/reservations');
const { report, match } = require('../src/performance');
const { createHandler } = require('../src/mcp');
const { start } = require('../src/server');
const cli = require('../src/cli-extra');

function board(t, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return new Store({ dataDir, ...opts });
}
let n = 0;
// One task from claim to approval, sent back `corrections` times.
function work(s, agent, { skills = [], files = [], corrections = 0, usage } = {}) {
  const t = s.createTask({ actor: 'planner', title: `Job number ${++n}`, skills, files, review: true });
  s.claimTask(t.id, { actor: agent });
  if (usage) s.reportProgress(t.id, { actor: agent, progress: 50, usage });
  for (let i = 0; i <= corrections; i++) {
    s.submitForReview(t.id, { actor: agent, summary: 'ready', verification: 'npm test: pass' });
    s.reviewTask(t.id, { actor: 'judge', approve: i === corrections, comment: 'one more thing' });
  }
  return t.id;
}
const of = (r, name) => r.agents.find((a) => a.agent === name);

test('attempts are read from the log: accepted, corrected, expired, passed on and broken on landing', (t) => {
  let time = Date.now();
  const s = board(t, { leaseMs: 60000, now: () => time });
  work(s, 'ada', { skills: ['db'], usage: { tokens: 1000, costUsd: 0.2 } });
  work(s, 'ada#2', { skills: ['db'], corrections: 2, usage: { tokens: 3000, costUsd: 0.4 } });
  const broke = work(s, 'ada', { files: ['src/api/users.js'] });
  s.withLock((d) => Store.log(d, 'agenthaven', 'landing.failed', broke, 'npm test failed'));
  const given = s.createTask({ actor: 'planner', title: 'Hand me over' });
  s.claimTask(given.id, { actor: 'ada' });
  s.handoff(given.id, { actor: 'ada', to: 'bob', summary: 'half done' });
  s.updateTask(given.id, { actor: 'bob', version: s.getTask(given.id).version, status: 'done' });
  const slow = s.createTask({ actor: 'planner', title: 'Goes quiet' });
  s.claimTask(slow.id, { actor: 'bob' });
  time += 50000; s.heartbeat({ actor: 'judge' }); // the board is not asleep, only bob is quiet
  time += 50000; s.fresh();
  assert.equal(s.getTask(slow.id).assignee, null);

  const r = report(s);
  const ada = of(r, 'ada');
  assert.deepEqual([ada.clean, ada.corrected, ada.broke, ada.expired, ada.passedOn, ada.sentBack, ada.results], [1, 1, 1, 0, 1, 2, 3], 'both windows of ada count together');
  assert.equal(ada.medianCostUsd, 0.3);
  assert.equal(ada.medianTokens, 2000);
  assert.deepEqual(ada.areas.map((a) => [a.area, a.results]), [['skill:db', 2], ['files:src/api', 1]]);
  const bob = of(r, 'bob');
  assert.deepEqual([bob.clean, bob.expired, bob.results], [1, 1, 2]);
  assert.equal(of(r, 'judge'), undefined, 'reviewing is not doing the work');
  assert.deepEqual(report(s, { area: 'db' }).agents.map((a) => [a.agent, a.results]), [['ada', 2]]);
  assert.throws(() => report(s, { limit: 0 }), /limit/);
});

test('one lucky result does not beat a long good record', (t) => {
  const s = board(t);
  for (let i = 0; i < 18; i++) work(s, 'steady', { skills: ['api'], corrections: i % 9 === 0 ? 1 : 0 });
  for (let i = 0; i < 8; i++) work(s, 'shaky', { skills: ['api'], corrections: 1 });
  work(s, 'lucky', { skills: ['api'] });
  const r = report(s);
  assert.equal(r.agents[0].agent, 'steady');
  assert.equal(of(r, 'steady').confidence, 'high');
  assert.equal(of(r, 'lucky').confidence, 'low');
  assert.ok(of(r, 'lucky').score < 0.95 && of(r, 'lucky').score > of(r, 'shaky').score);
});

test('an agent that takes the hard work is not punished for it', (t) => {
  const s = board(t);
  // Legacy work goes wrong for everybody; docs never do. "brave" beats the others where it is hard.
  for (let i = 0; i < 12; i++) work(s, 'other', { skills: ['legacy'], corrections: 1 });
  for (let i = 0; i < 12; i++) work(s, 'brave', { skills: ['legacy'], corrections: i % 2 });
  for (let i = 0; i < 12; i++) work(s, 'other', { skills: ['docs'] });
  for (let i = 0; i < 12; i++) work(s, 'easy', { skills: ['docs'], corrections: i % 6 === 0 ? 1 : 0 });
  const r = report(s);
  const raw = (a) => (a.clean + a.corrected / 2) / a.results;
  assert.ok(raw(of(r, 'brave')) < raw(of(r, 'easy')), 'the plain average would say otherwise');
  assert.ok(of(r, 'brave').score > of(r, 'easy').score);
});

test('a match needs permission first, then evidence, and changes nothing', (t) => {
  const s = board(t);
  for (const [actor, skills] of [['pro', ['db']], ['novice', ['db']], ['writer', ['docs']], ['boss', []]]) s.registerAgent({ actor, skills });
  for (let i = 0; i < 6; i++) { work(s, 'pro', { skills: ['db'] }); work(s, 'novice', { skills: ['db'], corrections: 1 }); }
  const task = s.createTask({ actor: 'planner', title: 'Speed up the query', skills: ['db'], files: ['src/query.js'] });
  const before = s.getTask(task.id);
  let r = match(s, task.id, { limit: 10 });
  assert.equal(r.suggested, 'pro');
  assert.match(r.why, /6 results in skill:db/);
  assert.match(r.candidates.find((c) => c.agent === 'writer').blockers.join(), /does not list the skill db/);
  assert.deepEqual(s.getTask(task.id), before);

  reserve(s, { actor: 'novice', paths: ['src/query.js'] });
  r = match(s, task.id, { limit: 10 });
  assert.equal(r.suggested, 'novice', 'the files are reserved: only their holder can start');
  assert.match(r.candidates.find((c) => c.agent === 'pro').blockers.join(), /files are in use/);

  const fresh = s.createTask({ actor: 'planner', title: 'A new kind of work', skills: ['docs'] });
  r = match(s, fresh.id);
  assert.equal(r.suggested, 'writer');
  assert.match(r.why, /little evidence/);
  const waits = s.createTask({ actor: 'planner', title: 'Later', dependsOn: [fresh.id] });
  r = match(s, waits.id);
  assert.equal(r.suggested, null);
  assert.match(r.why, /waits on/);
});

test('archived work keeps counting, and MCP, HTTP and the CLI give the same answer', async (t) => {
  const s = board(t);
  s.registerAgent({ actor: 'ada', skills: ['db'] });
  const id = work(s, 'ada', { skills: ['db'] });
  const open = s.createTask({ actor: 'planner', title: 'Open work', skills: ['db'] });
  archive.archiveTask(s, id, { actor: 'you' });
  const want = report(s);
  assert.deepEqual(want.agents[0].areas.map((a) => a.area), ['skill:db']);
  const h = createHandler({ store: s, agent: 'lead' });
  const call = (name, args) => JSON.parse(h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).result.content[0].text);
  assert.deepEqual(call('agent_performance', {}), want);
  assert.equal(call('match_agents', { id: open.id }).suggested, 'ada');
  assert.deepEqual(cli.run('performance', [], { store: () => s }), want);
  assert.equal(cli.run('match', [open.id], { store: () => s }).suggested, 'ada');
  const { server, url } = await start({ store: s, port: 0 });
  try {
    assert.deepEqual(await (await fetch(`${url}api/agents/performance`)).json(), want);
    assert.equal((await (await fetch(`${url}api/tasks/${open.id}/match`)).json()).suggested, 'ada');
    assert.equal((await fetch(`${url}api/tasks/task_none/match`)).status, 404);
  } finally { server.close(); }
});
