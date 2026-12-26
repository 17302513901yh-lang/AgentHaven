'use strict';
// How often does match_agents suggest the agent that is really best? Three
// simulated agents with a known chance that work is accepted at once; no model
// calls. The best one has the last name, so a tie never helps it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { match } = require('../src/performance');

const CHANCE = { b: 0.65, c: 0.5, z: 0.85 };
const BOARDS = 200;
let seed = 42;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

for (const results of [2, 5, 10, 20]) {
  let right = 0;
  for (let k = 0; k < BOARDS; k++) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'match-'));
    const s = new Store({ dataDir });
    s.withLock((d) => {
      const at = new Date().toISOString();
      for (const name of Object.keys(CHANCE)) d.agents[name] = { name, kind: 'llm', skills: ['x'], lastSeen: at };
      for (const name of Object.keys(CHANCE)) {
        for (let i = 0; i < results; i++) {
          const id = `task_${name}${i}`;
          d.tasks.push({ id, title: id, status: 'done', skills: ['x'], files: [], dependsOn: [], createdAt: at });
          Store.log(d, name, 'task.claimed', id);
          if (random() > CHANCE[name]) Store.log(d, 'judge', 'task.changes_requested', id);
          Store.log(d, name, 'task.done', id);
        }
      }
    });
    const task = s.createTask({ actor: 'planner', title: 'New work', skills: ['x'] });
    if (match(s, task.id).suggested === 'z') right += 1;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`${results} results per agent: the best agent suggested on ${right} of ${BOARDS} boards (${Math.round((right / BOARDS) * 100)}%)`);
}
