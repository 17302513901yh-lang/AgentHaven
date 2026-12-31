'use strict';
// #79: link / sync / unlink / instructions / board / config have library tests,
// but no test ran the real CLI switch. These tests start bin/agenthaven.js in a
// temporary AGENTHAVEN_HOME and a temporary shared folder, so a wrong argument
// index or a renamed setting fails CI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'bin', 'agenthaven.js');

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-cli-cmds-'));
  const share = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-cli-share-'));
  const env = { ...process.env, AGENTHAVEN_HOME: home, AGENTHAVEN_WORKSPACE: 'default' };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args],
    { cwd: home, encoding: 'utf8', env });
  return { home, share, run };
}

test('link writes the workboard files and refuses a missing folder', () => {
  const { share, run } = fixture();
  const missing = run('link');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /usage: agenthaven link <folder>/);

  const linked = run('link', share);
  assert.equal(linked.status, 0);
  assert.match(linked.stdout, /Linked workspace "default" to/);
  assert.match(linked.stdout, /WORKBOARD\.md/);
  assert.ok(fs.existsSync(path.join(share, 'WORKBOARD.md')), 'WORKBOARD.md was created');
  assert.ok(fs.existsSync(path.join(share, 'LOGBOOK.md')), 'LOGBOOK.md was created');
});

test('sync applies an Inbox line; board, instructions and config print their answers', () => {
  const { share, run } = fixture();
  assert.equal(run('link', share).status, 0);

  const boardFile = path.join(share, 'WORKBOARD.md');
  fs.appendFileSync(boardFile, '\nyou: new P1 Try the board\n');
  const sync = run('sync');
  assert.equal(sync.status, 0);
  assert.match(sync.stdout, /1 command\(s\) applied/);
  assert.match(sync.stdout, /✓ you: new P1 Try the board — created task_/);

  const board = run('board');
  assert.equal(board.status, 0);
  assert.ok(board.stdout.startsWith('# Workboard — default'));

  const instructions = run('instructions');
  assert.equal(instructions.status, 0);
  assert.match(instructions.stdout, /## Shared workboard \(AgentHaven\)/);
  assert.match(instructions.stdout, /WORKBOARD\.md/);
  assert.ok(instructions.stdout.includes(boardFile), 'instructions name the linked WORKBOARD.md');

  const config = run('config', '--agent', 'codex', '--workspace', 'demo');
  assert.equal(config.status, 0);
  const parsed = JSON.parse(config.stdout);
  const args = parsed.mcpServers.agenthaven.args;
  assert.deepEqual(args.slice(-5), ['mcp', '--agent', 'codex', '--workspace', 'demo']);
});

test('unlink stops the sharing: sync and instructions then refuse', () => {
  const { share, run } = fixture();
  assert.equal(run('link', share).status, 0);
  const unlink = run('unlink');
  assert.equal(unlink.status, 0);
  assert.match(unlink.stdout, /is no longer shared as files/);

  for (const cmd of ['sync', 'instructions']) {
    const refused = run(cmd);
    assert.equal(refused.status, 1, `${cmd} without a link exits 1`);
    assert.match(refused.stderr, /is not linked to a folder; run: agenthaven link <folder>/);
  }
});
test('unlink refuses an unknown workspace without creating it', () => {
  const { home, run } = fixture();
  const bad = run('unlink', '--workspace', 'mian');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default/);
  assert.ok(!fs.existsSync(path.join(home, 'mian.json')), 'unknown workspace was not created');
});
test('dream refuses an unknown workspace without creating it', () => {
  const { home, run } = fixture();
  const bad = run('dream', '--workspace', 'mian');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default/);
  assert.ok(!fs.existsSync(path.join(home, 'mian.json')), 'unknown workspace was not created');
});
test('sync and instructions refuse an unknown workspace without creating it', () => {
  const { home, run } = fixture();
  for (const cmd of ['sync', 'instructions']) {
    const bad = run(cmd, '--workspace', 'mian');
    assert.equal(bad.status, 1, `${cmd} with unknown workspace exits 1`);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default/);
    assert.ok(!fs.existsSync(path.join(home, 'mian.json')), `${cmd} did not create unknown workspace`);
  }
});

test('reservation commands, stale, land status/config, archive list, restore and relate refuse an unknown workspace', () => {
  const { home, run } = fixture();
  const cases = [
    ['reserve', 'src/app.js', '--agent', 'codex'], ['release', 'all', '--agent', 'codex'],
    ['reservations'], ['stale'],
    ['land', 'status'], ['land', 'config', 'batch=3'], ['archive', 'list'],
    ['archive'], ['restore', 'abc'], ['relate', 'a', 'relates-to', 'b'],
  ];
  for (const args of cases) {
    const bad = run(...args, '--workspace', 'mian');
    assert.equal(bad.status, 1, `${args.join(' ')} with an unknown workspace exits 1`);
    assert.equal(bad.stdout, '', `${args.join(' ')} prints nothing on stdout`);
    assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default/, args.join(' '));
    assert.ok(!fs.existsSync(path.join(home, 'mian.json')), `${args.join(' ')} did not create the unknown workspace`);
  }
  // a real workspace still answers as before
  const ok = run('land', 'status', '--workspace', 'default');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).settings.batch, 8);
});

test('reservations stay in the selected workspace even on a fresh install', () => {
  const { share, run } = fixture();
  const reserved = run('reserve', 'src/app.js', '--agent', 'codex');
  assert.equal(reserved.status, 0, reserved.stderr);
  const listed = run('reservations', '--workspace', 'default');
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).map((r) => r.id), [JSON.parse(reserved.stdout).id]);

  assert.equal(run('link', share, '--workspace', 'main').status, 0);
  const other = run('reservations', '--workspace', 'main');
  assert.equal(other.status, 0, other.stderr);
  assert.deepEqual(JSON.parse(other.stdout), []);
});

test('radar requires a known workspace and reports on a configured one', () => {
  const { home, share, run } = fixture();
  const git = (...args) => spawnSync('git', args, { cwd: share, encoding: 'utf8' });
  assert.equal(git('init', '-b', 'main').status, 0);
  const commit = git('-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'init');
  assert.equal(commit.status, 0, commit.stderr);
  const setup = run('repo', share, '--workspace', 'main');
  assert.equal(setup.status, 0, setup.stderr);

  const bad = run('radar', '--workspace', 'mian');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default, main/);
  assert.ok(!fs.existsSync(path.join(home, 'mian.json')), 'unknown workspace was not created');

  const good = run('radar', '--workspace', 'main');
  assert.equal(good.status, 0, good.stderr);
  const { branches, conflicts } = JSON.parse(good.stdout);
  assert.deepEqual(branches, []);
  assert.deepEqual(conflicts, []);
});

test('checks refuses an unknown workspace without creating it', () => {
  const { home, run } = fixture();
  const list = run('checks', '--workspace', 'mian');
  assert.equal(list.status, 1);
  assert.equal(list.stdout, '');
  assert.match(list.stderr, /no workspace named "mian"; existing workspaces: default/);
  const save = run('checks', 'npm test', '--workspace', 'mian');
  assert.equal(save.status, 1);
  assert.match(save.stderr, /no workspace named "mian"/);
  assert.ok(!fs.existsSync(path.join(home, 'mian.json')), 'unknown workspace was not created');
});

test('webhooks, dod and policy refuse an unknown workspace without creating it', () => {
  const { home, run } = fixture();
  const cases = [
    ['webhooks'], ['webhooks', 'list'], ['webhooks', 'add', 'http://127.0.0.1:9000/hook'],
    ['webhooks', 'remove', 'wh_test'], ['webhooks', 'test', 'wh_test'],
    ['dod'], ['dod', 'add', 'tests pass'], ['dod', 'remove', '1'], ['dod', 'clear'],
    ['policy'], ['policy', 'staleHours=12'], ['policy', 'archiveDays=7'],
  ];
  for (const args of cases) {
    const bad = run(...args, '--workspace', 'typo');
    assert.equal(bad.status, 1, args.join(' '));
    assert.equal(bad.stdout, '', args.join(' '));
    assert.match(bad.stderr, /no workspace named "typo"; existing workspaces: default/, args.join(' '));
    assert.deepEqual(fs.readdirSync(home), [], args.join(' '));
  }
});

test('webhooks, dod and policy read and change the selected workspace', () => {
  const { home, share, run } = fixture();
  assert.equal(run('link', share, '--workspace', 'main').status, 0);
  const inMain = (...args) => {
    const result = run(...args, '--workspace', 'main');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  const url = 'http://127.0.0.1:9000/hook';
  inMain('webhooks', 'add', url);
  assert.equal(inMain('webhooks', 'list').webhooks[0].url, url);
  inMain('dod', 'add', 'tests pass');
  assert.deepEqual(inMain('dod').dod, ['tests pass']);
  inMain('policy', 'staleHours=12');
  assert.equal(inMain('policy').staleHours, 12);
  assert.ok(!fs.existsSync(path.join(home, 'default.json')));
});

test('runner, run, runs and diff refuse a misspelled workspace without creating it', () => {
  const { home, run } = fixture();
  for (const args of [['runner', 'max=3'], ['run', 'task_1234'], ['runs'], ['diff', 'task_1234']]) {
    const bad = run(...args, '--workspace', 'typo');
    assert.equal(bad.status, 1, args.join(' '));
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /no workspace named "typo"; existing workspaces: default/);
    assert.ok(!fs.existsSync(path.join(home, 'typo.json')), args.join(' '));
  }

  const good = run('runner', 'max=3', '--workspace', 'default');
  assert.equal(good.status, 0, good.stderr);
  assert.ok(fs.existsSync(path.join(home, 'default.json')));
});

test('dream --prompt works with an unknown workspace', () => {
  const { run } = fixture();
  const prompt = run('dream', '--prompt', '--workspace', 'mian');
  assert.equal(prompt.status, 0);
  assert.ok(prompt.stdout.length > 0);
});
test('unlink reports when a known workspace is not linked', () => {
  const { run } = fixture();
  const unlink = run('unlink');
  assert.equal(unlink.status, 0);
  assert.match(unlink.stdout, /Workspace "default" is not linked to a folder/);
});
// #128: a typo in --workspace (or in AGENTHAVEN_WORKSPACE) used to print an
// empty board and exit 0. Only the two read-only commands refuse; `default`
// still counts as existing before any file has been written.
test('status and board refuse an unknown workspace, default stays usable', () => {
  const { home, share, run } = fixture();

  const fresh = run('status');
  assert.equal(fresh.status, 0);
  assert.match(fresh.stdout, /The board is empty\./);

  assert.equal(run('link', share, '--workspace', 'main').status, 0);
  const known = run('board', '--workspace', 'main');
  assert.equal(known.status, 0);
  assert.ok(known.stdout.startsWith('# Workboard — main'));

  for (const cmd of ['status', 'board']) {
    const bad = run(cmd, '--workspace', 'nosuch');
    assert.equal(bad.status, 1, `${cmd} with an unknown workspace must fail`);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /no workspace named "nosuch"; existing workspaces: default, main/);
  }

  const envBad = spawnSync(process.execPath, [CLI, 'status'], {
    cwd: home, encoding: 'utf8',
    env: { ...process.env, AGENTHAVEN_HOME: home, AGENTHAVEN_WORKSPACE: 'mian' },
  });
  assert.equal(envBad.status, 1);
  assert.match(envBad.stderr, /no workspace named "mian"; existing workspaces: default, main/);
});

for (const cmd of ['timeline', 'performance', 'decisions', 'simulate']) {
  test(`${cmd} accepts a fresh default workspace and refuses an unknown one`, () => {
    const { home, share, run } = fixture();
    const fresh = run(cmd, '--workspace', 'default');
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(JSON.parse(fresh.stdout)[cmd === 'simulate' ? 'openTasks' : 'total'], 0);
    assert.ok(!fs.existsSync(path.join(home, 'default.json')));

    assert.equal(run('link', share, '--workspace', 'main').status, 0);
    const bad = run(cmd, '--workspace', 'mian');
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /no workspace named "mian"; existing workspaces: default, main/);
    assert.ok(!fs.existsSync(path.join(home, 'mian.json')));
  });
}

test('<command> --help and -h print the usage without running the command (#179)', () => {
  const { home, share, run } = fixture();
  for (const args of [['status', '--help'], ['serve', '--help'], ['connect', '-h'], ['link', share, '--help'], ['board', '-h']]) {
    const res = run(...args);
    assert.equal(res.status, 0, `${args.join(' ')} exits 0`);
    assert.match(res.stdout, /^AgentHaven — one shared work board/, `${args.join(' ')} prints the usage`);
    assert.doesNotMatch(res.stdout, /Board: \d+ to do/, `${args.join(' ')} does not run the command`);
  }
  assert.ok(!fs.existsSync(path.join(share, 'WORKBOARD.md')), 'link --help did not link the folder');
  assert.deepEqual(fs.readdirSync(home), [], 'nothing was written to AGENTHAVEN_HOME');
});

test('a mistyped command suggests the closest command instead of printing the help (#209)', () => {
  const { home, run } = fixture();
  for (const [typed, meant] of [['stauts', 'status'], ['boards', 'board'], ['conect', 'connect']]) {
    const res = run(typed);
    assert.equal(res.status, 1, `${typed} exits 1`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr,
      `Unknown command "${typed}". Did you mean "${meant}"?\nRun "agenthaven --help" for all commands.\n`);
  }

  const banana = run('banana');
  assert.equal(banana.status, 1, 'banana exits 1');
  assert.equal(banana.stderr, 'Unknown command "banana".\nRun "agenthaven --help" for all commands.\n');
  assert.doesNotMatch(banana.stderr, /Usage:/, 'the full help is not printed');

  assert.equal(run('run-chekcs').stderr.includes('run-checks'), false, 'the internal run-checks is never suggested');

  for (const args of [[], ['help'], ['--help']]) {
    const res = run(...args);
    assert.equal(res.status, 0, `"${args.join(' ')}" exits 0`);
    assert.match(res.stdout, /^AgentHaven — one shared work board/);
    assert.match(res.stdout, /Usage:/);
  }
  assert.deepEqual(fs.readdirSync(home), [], 'nothing was written to AGENTHAVEN_HOME');
});

test('link refuses an existing file without saving it as the linked folder (#246)', () => {
  const { home, run } = fixture();
  const file = path.join(home, 'notes.txt');
  fs.writeFileSync(file, 'hello\n');

  const res = run('link', file);
  assert.equal(res.status, 1, 'linking a file exits 1');
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, `not a folder: ${file}\n`);

  const instr = run('instructions');
  assert.equal(instr.status, 1, 'workspace remains unlinked');
  assert.match(instr.stderr, /is not linked to a folder; run: agenthaven link <folder>/);

  const newDir = path.join(home, 'new-board-dir');
  const created = run('link', newDir);
  assert.equal(created.status, 0, 'linking a non-existent folder still creates it');
  assert.ok(fs.existsSync(path.join(newDir, 'WORKBOARD.md')));
});

test('link refuses a folder already shared by another workspace (#269)', () => {
  const { home, share, run } = fixture();
  assert.equal(run('link', share, '--workspace', 'main').status, 0);
  const board = path.join(share, 'WORKBOARD.md');
  const before = fs.readFileSync(board, 'utf8');

  const bad = run('link', share, '--workspace', 'mian');
  assert.equal(bad.status, 1, 'linking a folder another workspace shares exits 1');
  assert.equal(bad.stdout, '');
  assert.equal(bad.stderr, `folder ${share} is already shared by workspace "main"; run "agenthaven unlink --workspace main" first\n`);
  assert.ok(!fs.existsSync(path.join(home, 'mian.json')), 'no workspace file was created');
  assert.equal(fs.readFileSync(board, 'utf8'), before, 'the board was not rewritten');

  const again = run('link', share, '--workspace', 'main');
  assert.equal(again.status, 0, 'the owning workspace can re-link its folder');
  assert.match(fs.readFileSync(board, 'utf8'), /^# Workboard — main/);

  const free = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-cli-free-'));
  const created = run('link', free, '--workspace', 'mian');
  assert.equal(created.status, 0, 'a new workspace can link a free folder');
  assert.match(fs.readFileSync(path.join(free, 'WORKBOARD.md'), 'utf8'), /^# Workboard — mian/);
});

test('status --json gives scripts one object without changing the text output', () => {
  const { home, run } = fixture();
  const { Store } = require('../src/store');
  const s = new Store({ dataDir: home });
  s.setGoal({ actor: 'you', text: 'Ship the board', doneWhen: 'all tasks done' });
  const t = s.createTask({ title: 'Fix retry bug', actor: 'you' });
  s.claimTask(t.id, { actor: 'claude' });
  s.askQuestion(t.id, { actor: 'claude', to: 'humans', question: 'Which runner should CI use?' });

  const json = run('status', '--json');
  assert.equal(json.status, 0, json.stderr);
  const j = JSON.parse(json.stdout);
  assert.equal(j.workspace, 'default');
  assert.deepEqual(j.goal, { text: 'Ship the board', doneWhen: 'all tasks done' });
  assert.deepEqual(j.counts, { todo: 0, doing: 0, blocked: 1, review: 0, done: 0 });
  assert.deepEqual(j.working.map((a) => [a.name, a.tasks.map((x) => [x.title, x.status])]), [['claude', [['Fix retry bug', 'blocked']]]]);
  assert.equal(j.waiting.length, 1);
  assert.equal(j.waiting[0].kind, 'question');
  assert.equal(j.waiting[0].text, 'Which runner should CI use?');

  const text = run('status');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Goal: Ship the board \(done when: all tasks done\)/);
  assert.match(text.stdout, /Board: 0 to do, 0 doing, 1 blocked/);
  assert.match(text.stdout, /claude → "Fix retry bug" \(blocked\)/);
  assert.match(text.stdout, /question to humans: Which runner should CI use\?/);
  assert.doesNotMatch(text.stdout, /\{/);

  const bad = run('status', '--bogus');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown option --bogus/);
});
