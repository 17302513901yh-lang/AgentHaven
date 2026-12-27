'use strict';
// The other tests call the command functions directly. This one starts the real
// program, so a command that is listed but never reached does not go unnoticed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('../src/store'); // first, as in the program: the extensions plug into it
const extra = require('../src/cli-extra');

const bin = path.join(__dirname, '..', 'bin', 'agenthaven.js');

test('every listed board command is reached by the real program', { timeout: 180000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, AGENTHAVEN_HOME: dir, HOME: dir, USERPROFILE: dir } });
  const made = JSON.parse(cli('task', 'create', 'A task', '--agent', 'ada', '--json').stdout);
  for (const cmd of extra.COMMANDS) {
    const r = cli(cmd, 'nonsense-argument');
    assert.doesNotMatch(r.stderr + r.stdout, /Unknown command/, cmd);
  }
  for (const [args, key] of [[['decisions'], 'decisions'], [['performance'], 'agents'], [['match', made.id], 'candidates'], [['simulate', 'agents=1,2'], 'teams'], [['timeline'], 'spans'], [['timeline', made.id], 'steps'], [['stale'], null]]) {
    const r = cli(...args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    if (key) assert.ok(Array.isArray(out[key]), args.join(' '));
  }
  assert.match(cli('nonsense').stderr, /Unknown command "nonsense"/);
});
