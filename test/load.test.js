'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// A small round of bench/load.js: it exits with 1 when a task is done twice, claimed twice or an update is lost.
for (const extra of [[], ['kill']]) {
  test(`20 simulated agents in 4 processes finish the board${extra.length ? ' when one process is killed halfway' : ''}`, { timeout: 180000 }, () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bench', 'load.js'), 'agents=20', 'processes=4', 'tasks=80', ...extra], { encoding: 'utf8', timeout: 170000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /tasks\/s/);
    assert.doesNotMatch(r.stdout, /PROBLEMS/);
  });
}
