'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { createHandler, TOOLS } = require('../src/mcp');

function board(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return new Store({ dataDir });
}
const frozen = (t) => {
  process.env.AGENTHAVEN_FREEZE = '1';
  t.after(() => { delete process.env.AGENTHAVEN_FREEZE; });
};

test('readers share one copy until anyone writes, in this process or another', (t) => {
  const s = board(t);
  const other = new Store({ dataDir: s.dataDir });
  const a = s.createTask({ actor: 'ada', title: 'one' });
  const first = s.view();
  assert.equal(s.view(), first, 'no second parse');
  other.comment(a.id, { actor: 'bob', body: 'hello' });
  assert.notEqual(s.view(), first);
  assert.equal(s.getTask(a.id).comments.length, 1);
  assert.equal(first.tasks[0].comments.length, 0, 'what a reader holds does not change under it');
  s.comment(a.id, { actor: 'ada', body: 'own write' });
  assert.equal(s.getTask(a.id).comments.length, 2);
  // A file put back by hand (a restored backup) is noticed too.
  fs.copyFileSync(s.file, `${s.file}.copy`);
  s.createTask({ actor: 'ada', title: 'two' });
  assert.equal(s.listTasks().length, 2);
  fs.renameSync(`${s.file}.copy`, s.file);
  assert.equal(s.listTasks().length, 1);
});

test('a change that is refused halfway leaves nothing behind in the shared copy', (t) => {
  const s = board(t);
  s.createTask({ actor: 'ada', title: 'one' });
  s.view();
  assert.throws(() => s.withLock((d) => { d.tasks[0].title = 'changed'; d.tasks.push({ id: 'x' }); throw new Error('no'); }), /no/);
  assert.deepEqual(s.view().tasks.map((x) => x.title), ['one']);
});

test('no tool changes the shared copy', (t) => {
  const s = board(t);
  frozen(t);
  s.registerAgent({ actor: 'ada', skills: ['db'] });
  const a = s.createTask({ actor: 'ada', title: 'Speed up the query', skills: ['db'], files: ['src/q.js'], criteria: ['fast'] });
  s.createTask({ actor: 'ada', title: 'speed up query', dependsOn: [a.id] });
  s.addNote({ actor: 'ada', title: 'Query', body: 'speed matters', tags: ['lesson'] });
  s.claimTask(a.id, { actor: 'ada' });
  assert.throws(() => { s.view().tasks[0].title = 'x'; }, TypeError, 'the check itself works');
  const h = createHandler({ store: s, agent: 'ada' });
  const args = { search_tasks: { query: 'query' }, search_notes: { query: 'query' } };
  for (const tool of TOOLS) {
    const r = h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: args[tool.name] || (tool.inputSchema.required?.includes('id') ? { id: a.id } : {}) } });
    const text = r?.result?.content?.[0]?.text || JSON.stringify(r?.error || '');
    assert.doesNotMatch(text, /read only property|not extensible|Cannot (?:add|delete|assign)/, `${tool.name}: ${text.slice(0, 200)}`);
  }
});
