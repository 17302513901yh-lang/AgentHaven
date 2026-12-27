'use strict';
// How long an MCP call takes on a large board when another process wrote just
// before it, so nothing can come from an earlier call. No model calls.
// Pass the root of another checkout to compare: node bench/calls.js ../before
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const { Store } = require(path.join(root, 'src/store'));
const { createHandler } = require(path.join(root, 'src/mcp'));

for (const n of [1000, 10000]) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calls-'));
  const s = new Store({ dataDir });
  const writer = new Store({ dataDir });
  const task = s.createTask({ actor: 'a', title: 'x' });
  s.withLock((d) => {
    d.tasks = Array.from({ length: n }, (_, i) => ({ ...task, id: `t${i}`, title: `task ${i}`, dependsOn: i % 4 ? [`t${i - 1}`] : [], createdAt: new Date(i).toISOString() }));
  });
  const handle = createHandler({ store: s, agent: 'b' });
  for (const [name, args] of [['next_task', {}], ['get_context', { id: 't1' }], ['list_tasks', { ready: true }]]) {
    const ms = [];
    for (let i = 0; i < 40; i++) {
      writer.comment('t2', { actor: 'z', body: `note ${i}` });
      const start = performance.now();
      handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
      ms.push(performance.now() - start);
    }
    ms.sort((a, b) => a - b);
    console.log(`${n} tasks  ${name.padEnd(12)} p50 ${ms[19].toFixed(0)} ms  p95 ${ms[37].toFixed(0)} ms`);
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
}
