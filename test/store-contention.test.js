'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Store } = require('../src/store');

const board = (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'busy-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return new Store({ dataDir });
};
const platform = (t, value) => {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value });
  t.after(() => Object.defineProperty(process, 'platform', was));
};
// The next `times` calls of an fs function on a matching path fail the way Windows does.
const flaky = (t, name, times, match, code = 'EPERM') => {
  const real = fs[name];
  let left = times;
  t.mock.method(fs, name, (...args) => {
    if (left > 0 && args.some((a) => typeof a === 'string' && match.test(a))) { left -= 1; throw Object.assign(new Error(`${code}: operation not permitted, ${name}`), { code }); }
    return real.apply(fs, args);
  });
  return () => left;
};

for (const [name, match] of [['mkdirSync', /\.lock$/], ['readFileSync', /default\.json$/], ['renameSync', /default\.json$/], ['rmdirSync', /\.lock$/], ['statSync', /\.lock$/]]) {
  test(`Windows: a moment of EPERM from ${name} is waited out, not reported`, (t) => {
    const s = board(t);
    s.createTask({ actor: 'a', title: 'first' });
    platform(t, 'win32');
    const left = flaky(t, name, 3, match);
    s.createTask({ actor: 'a', title: 'second' });
    assert.equal(left(), 0, 'the errors did happen');
    assert.equal(s.listTasks().length, 2);
    assert.equal(fs.existsSync(`${s.file}.lock`), false);
  });
}

test('elsewhere, and when it does not pass, a permission error is reported as it is', (t) => {
  const s = board(t);
  s.createTask({ actor: 'a', title: 'first' });
  platform(t, 'linux');
  flaky(t, 'mkdirSync', 1, /\.lock$/, 'EACCES');
  const started = Date.now();
  assert.throws(() => s.createTask({ actor: 'a', title: 'second' }), { code: 'EACCES' });
  assert.ok(Date.now() - started < 1000);
  assert.equal(s.listTasks().length, 1);
});

test('a lock that cannot be removed does not make a saved change look failed', (t) => {
  const s = board(t);
  flaky(t, 'rmdirSync', 1e9, /\.lock$/, 'ENOTEMPTY');
  assert.equal(s.createTask({ actor: 'a', title: 'saved' }).title, 'saved');
  t.mock.restoreAll();
  assert.equal(s.listTasks().length, 1);
});

test('eight processes writing 20 times each lose nothing and fail nothing', { timeout: 120000 }, async (t) => {
  const s = board(t);
  s.createTask({ actor: 'a', title: 'shared' });
  const code = `
    const { Store } = require(process.argv[1]);
    const s = new Store({ dataDir: process.argv[2] });
    process.once('message', () => {
      const failed = [];
      for (let i = 0; i < 20; i++) {
        for (let tries = 0; ; tries++) {
          try { s.addNote({ actor: process.argv[3], title: process.argv[3] + ' ' + i, body: 'x' }); s.listTasks(); break; } catch (e) {
            if (/workspace is busy/.test(e.message) && tries < 10) continue; // the documented answer: try again
            failed.push(e.code || e.message); break;
          }
        }
      }
      process.send(failed); process.disconnect();
    });
    process.send('ready');`;
  const workers = Array.from({ length: 8 }, (_, i) => spawn(process.execPath, ['-e', code, require.resolve('../src/store'), s.dataDir, `w${i}`], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  t.after(() => workers.forEach((w) => { if (w.exitCode === null) w.kill(); }));
  await Promise.all(workers.map((w) => once(w, 'message')));
  const answers = workers.map((w) => once(w, 'message'));
  workers.forEach((w) => w.send('go'));
  assert.deepEqual((await Promise.all(answers)).flatMap(([f]) => f), []);
  assert.equal(new Set(s.listNotes().map((x) => x.title)).size, 160);
});
