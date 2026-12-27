'use strict';
// Load test: many simulated agents on one board, spread over real processes that
// compete for the same workspace file. No model calls. Each agent takes a task,
// reports progress and finishes it, until the board is empty.
//
//   node bench/load.js [agents=1,10,100,1000] [tasks=400] [processes=8] [kill]
//
// It counts what must never happen (a task done twice, a lost update, a claim
// that two agents got) and exits with 1 when it did. `kill` stops one process
// the hard way halfway and checks that the others can go on.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { Store } = require('../src/store');

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : 0);

async function worker() {
  process.once('message', ({ dataDir, agents, first }) => {
    const s = new Store({ dataDir });
    const ms = { claim: [], progress: [], done: [] };
    const finished = [];
    let busy = 0;
    const errors = [];
    const timed = (kind, fn) => {
      for (;;) {
        const start = performance.now();
        try { const r = fn(); ms[kind].push(performance.now() - start); return r; } catch (err) {
          if (/workspace is busy/.test(err.message)) { busy += 1; continue; }
          errors.push(`${kind}: ${err.message}`);
          return null;
        }
      }
    };
    process.send('started');
    // The agents of this process take turns; the processes compete.
    for (let i = 0, idle = 0; idle < agents; i = (i + 1) % agents) {
      const actor = `agent-${first + i}`;
      const r = timed('claim', () => s.nextTask({ actor, claim: true }));
      if (!r?.task) { idle += 1; continue; }
      idle = 0;
      timed('progress', () => s.reportProgress(r.task.id, { actor, progress: 50, usage: { tokens: 10 } }));
      const now = s.getTask(r.task.id);
      if (timed('done', () => s.updateTask(now.id, { actor, version: now.version, status: 'done' }))) finished.push(now.id);
    }
    process.send({ ms, finished, busy, errors, rss: process.memoryUsage().rss }, () => process.exit(0));
  });
}

async function round({ agents, tasks, processes, kill }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-'));
  try {
    const s = new Store({ dataDir });
    const one = s.createTask({ actor: 'planner', title: 'x' });
    s.withLock((d) => { d.tasks = Array.from({ length: tasks }, (_, i) => ({ ...one, id: `task_${i}`, title: `task ${i}`, files: [`src/f${i}.js`], dependsOn: i % 10 === 9 ? [`task_${i - 1}`] : [] })); });
    const count = Math.min(processes, agents);
    const share = Math.floor(agents / count);
    const kids = Array.from({ length: count }, () => fork(__filename, ['worker']));
    const cpu = os.cpus().length;
    const started = performance.now();
    const answers = kids.map((k, i) => new Promise((resolve) => {
      k.on('message', (m) => { if (m !== 'started') resolve(m); });
      k.on('exit', () => resolve(null));
      k.send({ dataDir, first: i * share, agents: i === count - 1 ? agents - share * (count - 1) : share });
    }));
    let killed = false;
    if (kill && count > 1) {
      while (s.view().tasks.filter((t) => t.status === 'done').length < tasks / 4) await new Promise((r) => setTimeout(r, 20));
      kids[0].kill('SIGKILL');
      await once(kids[0], 'exit');
      killed = true;
    }
    const got = (await Promise.all(answers)).filter(Boolean);
    const seconds = (performance.now() - started) / 1000;
    const data = s.read();
    const finished = got.flatMap((g) => g.finished);
    const claims = new Map();
    for (const e of data.log) if (e.action === 'task.claimed') claims.set(e.ref, (claims.get(e.ref) || 0) + 1);
    const held = data.tasks.filter((t) => t.status === 'doing').length;
    const done = data.tasks.filter((t) => t.status === 'done');
    // Work the killed process held stays claimed until its lease ends; its dependants wait with it.
    const open = tasks - done.length;
    const problems = {
      doneTwice: finished.length - new Set(finished).size,
      claimedTwice: [...claims.values()].filter((n) => n > 1).length,
      lostUpdates: done.filter((t) => t.usage.tokens !== 10).length + finished.filter((id) => data.tasks.find((t) => t.id === id).status !== 'done').length,
      unfinished: killed ? Math.max(0, open - held * 2) : open,
      errors: got.reduce((n, g) => n + g.errors.length, 0),
    };
    const all = (k) => got.flatMap((g) => g.ms[k]).sort((a, b) => a - b);
    const row = (k) => { const l = all(k); return `${pct(l, 0.5).toFixed(0)}/${pct(l, 0.95).toFixed(0)}/${pct(l, 0.99).toFixed(0)}`; };
    console.log(`${String(agents).padStart(5)} agents  ${count} processes  ${tasks} tasks  ${seconds.toFixed(1)} s  ${(done.length / seconds).toFixed(0)} tasks/s  claim ${row('claim')}  progress ${row('progress')}  done ${row('done')} ms (p50/p95/p99)  busy ${got.reduce((n, g) => n + g.busy, 0)}  ${Math.round(Math.max(...got.map((g) => g.rss)) / 1048576)} MB  ${cpu} cores${killed ? `  one process killed, ${held} task(s) held by it` : ''}`);
    const bad = Object.entries(problems).filter(([, n]) => n);
    if (bad.length) { console.log('  PROBLEMS', Object.fromEntries(bad), got.flatMap((g) => g.errors).slice(0, 3)); process.exitCode = 1; }
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
}

if (process.argv[2] === 'worker') worker();
else {
  const opts = Object.fromEntries(process.argv.slice(2).filter((a) => a.includes('=')).map((a) => a.split('=')));
  const kill = process.argv.includes('kill');
  (async () => {
    for (const agents of (opts.agents || '1,10,100,1000').split(',').map(Number)) await round({ agents, tasks: Number(opts.tasks || 400), processes: Number(opts.processes || 8), kill });
  })();
}
