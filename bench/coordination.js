'use strict';
// Run on a checkout containing dependency routing and portable resume.
// Synthetic inputs only. No imports from a live workspace.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Store, ACTIVE } = require('../src/store');
if (!fs.existsSync(path.join(__dirname, '../src/schedule.js')) || !Store.prototype.resumePacket) {
  console.error('Requires dependency routing and portable resume. See BENCHMARKS.md for checkout instructions.');
  process.exit(2);
}
const { schedule } = require('../src/schedule');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-bench-'));
const actor = 'bench';
const row = (i, parents = []) => ({ id: 't' + i, status: 'todo', files: [], priority: 2,
  createdAt: new Date(i).toISOString(), dependsOn: parents });
function measure(fn, samples) {
  fn();
  const cpu = process.cpuUsage();
  const values = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    fn();
    values.push(performance.now() - start);
  }
  values.sort((a, b) => a - b);
  const elapsed = process.cpuUsage(cpu);
  const pct = p => +values[Math.ceil(samples * p) - 1].toFixed(3);
  return { samples, p50: pct(.5), p95: pct(.95), p99: pct(.99), cpuMs: (elapsed.user + elapsed.system) / 1000,
    rssMiB: Math.round(process.memoryUsage().rss / 1048576) };
}

// Discrete time, two workers. Recompute the real comparator on each tick.
function ticks(long, depth) {
  const tasks = [row(0), row(1), row(2), row(3, ['t2']), row(4, ['t3'])];
  const duration = [1, long, 1, 1, 1];
  tasks.forEach((t, i) => { t.left = duration[i]; });
  let time = 0;
  while (tasks.some(t => t.left)) {
    const index = schedule(tasks, ACTIVE);
    const ready = tasks.filter(t => t.status === 'todo' && !index.dependencies(t).length);
    if (depth) ready.sort(index.order);
    const running = tasks.filter(t => t.status === 'doing');
    for (const t of ready.slice(0, 2 - running.length)) t.status = 'doing';
    for (const t of tasks) if (t.status === 'doing' && --t.left === 0) t.status = 'done';
    assert.ok(++time < 100);
  }
  return time;
}
try {
  console.log({ node: process.version, os: process.platform, arch: process.arch });
  for (const long of [1, 10]) console.log({ long, fifo: ticks(long, false), depth: ticks(long, true) });
  const s = new Store({ dataDir });
  const { id } = s.createTask({ actor, title: 'Review API', criteria: ['test'] });
  const bytes = x => Buffer.byteLength(JSON.stringify(x));
  for (const count of [0, 20]) {
    for (let i = 0; i < count; i++) s.comment(id, { actor, body: 'discussion '.repeat(80) + i });
    console.log({ count, contextBytes: bytes(s.getContext(id)), resumeBytes: bytes(s.resumePacket(id)) });
  }
  for (const n of [100, 1000, 10000, 100000]) {
    // Every fourth task begins a chain of four. One simulated dispatch wave
    // per team size shares a snapshot. No storage writes or actual leases.
    const tasks = Array.from({ length: n }, (_, i) => row(i, i % 4 ? ['t' + (i - 1)] : []));
    const sizes = [1, 5, 10, 25, 50, 100, 250, 1000];
    const wave = () => {
      const index = schedule(tasks, ACTIVE);
      const ready = tasks.filter(t => !index.dependencies(t).length).sort(index.order);
      for (const size of sizes) {
        const picks = ready.slice(0, size).map(t => t.id);
        assert.equal(new Set(picks).size, Math.min(n / 4, size));
      }
    };
    console.log(JSON.stringify({ n, waveMs: measure(wave, 100) }));
    if (n <= 10000) {
      const store = new Store({ dataDir, workspace: 'w' + n });
      const template = store.createTask({ actor, title: 'fixture' });
      store.withLock(data => { data.tasks = tasks.map(t => ({ ...template, ...t })); });
      const query = () => assert.equal(store.nextTask({ actor }).chainLength, 4);
      console.log(JSON.stringify({ n, jsonBytes: fs.statSync(path.join(dataDir, 'w' + n + '.json')).size,
        previewMs: measure(query, 100) }));
    }
  }
} finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
