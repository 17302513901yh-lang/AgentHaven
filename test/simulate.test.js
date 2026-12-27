'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { simulate, play, chainOf } = require('../src/simulate');
const { createHandler } = require('../src/mcp');
const { start } = require('../src/server');
const cli = require('../src/cli-extra');

function board(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const s = new Store({ dataDir });
  return { s, add: (title, opts) => s.createTask({ actor: 'you', title, ...opts }) };
}
const minutes = (r) => Object.fromEntries(r.teams.map((x) => [x.agents, x.minutes]));

test('sums you can check by hand', (t) => {
  const { s, add } = board(t);
  for (const x of 'abcd') add(`Independent ${x}`);
  let r = simulate(s, { minutesPerTask: 10, agents: [1, 2, 3, 4, 8] });
  assert.deepEqual(minutes(r), { 1: 40, 2: 20, 3: 20, 4: 10, 8: 10 });
  assert.equal(r.suggested, 4);
  assert.equal(r.teams.at(-1).busy, 0.5);
  const a = add('First');
  const b = add('Then', { dependsOn: [a.id] });
  add('Last', { dependsOn: [b.id] });
  r = simulate(s, { minutesPerTask: 10, agents: [1, 3, 50] });
  assert.deepEqual(minutes(r), { 1: 70, 3: 30, 50: 30 });
  assert.equal(r.longestChainMinutes, 30);
  assert.equal(r.suggested, 3);
});

test('tasks on the same files take turns, also through a folder', (t) => {
  const { s, add } = board(t);
  add('A', { files: ['src/api'] });
  add('B', { files: ['src/api/users.js'] });
  add('C', { files: ['docs'] });
  const r = simulate(s, { minutesPerTask: 10, agents: [3] });
  assert.equal(r.teams[0].minutes, 20);
  assert.equal(r.teams[0].heldUpByFiles, 10);
});

test('subtasks count, their parent does not, and work under way counts for what is left', (t) => {
  const { s, add } = board(t);
  const big = add('Big');
  s.splitTask(big.id, { actor: 'you', parts: ['one', 'two'] });
  add('After it', { dependsOn: [big.id] });
  assert.equal(simulate(s, { minutesPerTask: 10, agents: [2] }).teams[0].minutes, 20);
  const { s: s2, add: add2 } = board(t);
  const half = add2('Half done');
  s2.claimTask(half.id, { actor: 'ada' });
  s2.reportProgress(half.id, { actor: 'ada', progress: 75 });
  assert.equal(simulate(s2, { minutesPerTask: 40, agents: [1] }).teams[0].minutes, 10);
});

test('a circle is reported, not waited for', (t) => {
  const { s, add } = board(t);
  const a = add('A');
  const b = add('B', { dependsOn: [a.id] });
  add('Free');
  s.withLock((d) => { d.tasks.find((x) => x.id === a.id).dependsOn = [b.id]; });
  const r = simulate(s, { minutesPerTask: 10, agents: [1] });
  assert.equal(r.stuck, 2);
  assert.equal(r.teams[0].minutes, 10);
  assert.match(r.notes[0], /circle/);
});

test('durations come from this kind of work, and it says how sure it is', (t) => {
  const { s, add } = board(t);
  add('Open docs', { skills: ['docs'] });
  let r = simulate(s, { agents: [1] });
  assert.equal(r.certainty, 'guess');
  assert.ok(r.teams[0].minutes >= 15 && r.teams[0].minutes <= 60);
  const at = (m) => new Date(Date.UTC(2026, 0, 1) + m * 60000).toISOString();
  s.withLock((d) => {
    let n = 0;
    for (const [skill, took, cost] of [['docs', 5, 0.1], ['db', 90, 2]]) for (let i = 0; i < 12; i++) {
      const id = `task_h${n++}`;
      d.tasks.push({ id, title: id, status: 'done', skills: [skill], files: [], dependsOn: [], usage: { tokens: 0, costUsd: cost }, createdAt: at(0) });
      d.log.push({ id, seq: ++d.seq, at: at(0), actor: 'ada', action: 'task.claimed', ref: id }, { id: `${id}d`, seq: ++d.seq, at: at(took), actor: 'ada', action: 'task.done', ref: id });
    }
  });
  r = simulate(s, { agents: [1] });
  assert.equal(r.teams[0].minutes, 5);
  assert.equal(r.estimatedCostUsd, 0.1);
  assert.equal(r.certainty, 'fair');
  assert.deepEqual(simulate(s, { agents: [1] }), r, 'the same board gives the same forecast');
});

test('random plans stay within the limits that hold for every schedule', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let k = 0; k < 300; k++) {
    const n = 1 + Math.floor(rnd() * 25);
    const nodes = Array.from({ length: n }, (_, i) => ({ needs: new Set(Array.from({ length: i }, (__, j) => j).filter(() => rnd() < 0.12)), next: [], clash: [], parent: false }));
    nodes.forEach((x, i) => { for (const d of x.needs) nodes[d].next.push(i); });
    const took = nodes.map(() => 1 + Math.floor(rnd() * 50));
    const total = took.reduce((a, b) => a + b, 0);
    const chain = chainOf(nodes, took);
    for (const size of [1, 2, 5, 30]) {
      const p = play(nodes, took, size);
      assert.equal(p.done, n);
      assert.equal(p.work, total);
      assert.ok(p.time >= Math.max(chain, total / size) - 1e-9, 'never faster than the chain or the work allows');
      assert.ok(p.time <= total / size + chain * (1 - 1 / size) + 1e-9, 'never slower than Graham\'s bound for a team that does not idle');
      if (size === 1) assert.equal(p.time, total);
    }
  }
});

test('the same answer on MCP, HTTP and the CLI, wrong input refused, nothing changed', async (t) => {
  const { s, add } = board(t);
  for (let i = 0; i < 6; i++) add(`Job ${i}`);
  const before = s.view().seq;
  const want = simulate(s, { agents: [1, 2] });
  const h = createHandler({ store: s, agent: 'lead' });
  const call = (args) => h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'simulate_project', arguments: args } }).result;
  assert.deepEqual(JSON.parse(call({ agents: [1, 2] }).content[0].text), want);
  assert.equal(call({ agents: [0] }).isError, true);
  assert.deepEqual(cli.run('simulate', ['agents=1,2'], { store: () => s }), want);
  const { server, url } = await start({ store: s, port: 0 });
  try {
    assert.deepEqual(await (await fetch(`${url}api/simulate?agents=1,2`)).json(), want);
    assert.equal((await fetch(`${url}api/simulate?agents=x`)).status, 400);
  } finally { server.close(); }
  assert.equal(s.view().seq, before);
  assert.throws(() => simulate(s, { minutesPerTask: 0 }), /minutesPerTask/);
  assert.equal(simulate(board(t).s).openTasks, 0);
});

test('1,000 open tasks are forecast in seconds', (t) => {
  const { s, add } = board(t);
  const one = add('x');
  s.withLock((d) => { d.tasks = Array.from({ length: 1000 }, (_, i) => ({ ...one, id: `t${i}`, title: `t${i}`, files: [`src/m${i % 200}/f${i}.js`], dependsOn: i % 5 ? [`t${i - 1}`] : [] })); });
  const started = Date.now();
  const r = simulate(s);
  const ms = Date.now() - started;
  t.diagnostic(`${ms} ms, ${r.runs} runs`);
  assert.ok(ms < 20000, `${ms} ms`);
});
