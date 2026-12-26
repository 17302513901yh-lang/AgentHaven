'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { createHandler } = require('../src/mcp');
const { start } = require('../src/server');
const { reserve } = require('../src/reservations');
const { run } = require('../src/cli');

function board(t, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return new Store({ dataDir, ...opts });
}

test('handoff requires every skill and respects reservations, dependencies and closed tasks', t => {
  const s = board(t);
  const actor = 'lead1';
  s.registerAgent({ actor: 'onlyJS', skills: ['js'] });
  s.registerAgent({ actor: 'both', skills: ['js', 'db'] });
  const task = s.createTask({ actor, title: 'Query', skills: ['db'] });
  const opts = { actor, to: 'skill:js', summary: 'implement' };
  assert.equal(s.handoff(task.id, opts).assignee, 'both');
  const dep = s.createTask({ actor, title: 'dependent', dependsOn: [task.id] });
  assert.throws(() => s.handoff(dep.id, opts), /waiting/);
  const f = s.createTask({ actor, title: 'reserved', files: ['x.js'] });
  reserve(s, { actor, paths: ['x.js'] });
  assert.equal(s.handoff(f.id, opts).assignee, null);
  const done = s.createTask({ actor, title: 'finished' });
  s.updateTask(done.id, { actor, version: done.version, status: 'done' });
  assert.throws(() => s.handoff(done.id, opts), /already done/);
});

test('restart after lease loss preserves the previous manual next step and progress', t => {
  let time = Date.now();
  const opts = { leaseMs: 2000, now: () => time };
  const s = board(t, opts);
  const id = s.createTask({ actor: 'first', title: 'Recover', criteria: ['test'] }).id;
  s.handoff(id, { actor: 'first', to: 'second', summary: 'draft', nextSteps: 'check diff' });
  s.reportProgress(id, { actor: 'second', progress: 45, message: 'added parser' });
  time += 1200;
  s.heartbeat({ actor: 'third' });
  time += 900;
  const restarted = new Store({ dataDir: s.dataDir, ...opts });
  const p = restarted.resumePacket(id);
  assert.equal(p.lastTransfer.automatic, true);
  assert.equal(p.lastManual.nextSteps, 'check diff');
  assert.equal(p.progress, 45);
  assert.equal(p.progressNote, 'added parser');
  assert.equal(p.assignee, null);
  assert.equal(restarted.nextTask({ actor: 'third', claim: true }).task.id, id);
  assert.throws(() => s.reportProgress(id, { actor: 'second', progress: 99 }), /holds/);
});

test('one v1 packet via MCP, HTTP and CLI without unrelated context or implicit claim', async t => {
  const s = board(t);
  const actor = 'local';
  const id = s.createTask({ actor, title: 'Check API', description: 'x'.repeat(1600), files: ['src'], criteria: ['fixture'] }).id;
  const other = s.createTask({ actor, title: 'check  API', files: ['src/a'] });
  s.createTask({ actor, title: 'check API', files: ['docs'] });
  s.addNote({ actor, title: 'Private', body: 'unrelated' });
  s.claimTask(id, { actor });
  s.askQuestion(id, { actor, to: 'anyone', question: 'Which fixture?' });
  const p = s.resumePacket(id);
  assert.deepEqual(p.openQuestions, ['Which fixture?']);
  assert.deepEqual(p.possibleDuplicates, [other.id]);
  assert.deepEqual(p.omitted, ['objective']);
  assert.deepEqual(p.openCriteria, ['fixture']);
  assert.equal(p.receiptStatus, null);
  assert.ok(!JSON.stringify(p).includes('unrelated'));
  const h = createHandler({ store: s, agent: 'remote' });
  const call = resume => h({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'get_context', arguments: { id, resume } } }).result;
  assert.equal(call('yes').isError, true);
  assert.deepEqual(JSON.parse(call(true).content[0].text), p);
  let result;
  assert.equal(run('task', ['resume', id, '--json'], { dataDir: s.dataDir, stdout: { write: v => { result = JSON.parse(v); } } }), 0);
  assert.deepEqual(result, p);
  const { server, url } = await start({ store: s, port: 0 });
  try {
    const endpoint = url + 'api/tasks/' + id + '/context?resume=';
    assert.equal((await fetch(endpoint + 'yes')).status, 400);
    assert.deepEqual(await (await fetch(endpoint + 'true')).json(), p);
    assert.equal(s.getTask(id).version, p.version);
  } finally { server.close(); }
});
