'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Store } = require('../src/store');
const gitx = require('../src/git');
const checksx = require('../src/checks');
const runner = require('../src/runner');
const kinds = require('../src/agent-kinds');
const { decisions } = require('../src/decisions');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A stand-in for a vendor's command-line agent. What it does is a list of
// steps in a file; every start takes the next one, so a test says exactly what
// the agent answers in each turn. It writes down what it was told.
const AGENT = `
const fs = require('node:fs');
const [, , script, session] = process.argv;
let prompt = '';
process.stdin.on('data', (d) => { prompt += d; }).on('end', () => {
  const steps = JSON.parse(fs.readFileSync(script, 'utf8'));
  const step = steps.shift() || {};
  fs.writeFileSync(script, JSON.stringify(steps));
  fs.appendFileSync(script + '.seen', JSON.stringify({ prompt, session, cwd: process.cwd(), agent: process.env.AGENTHAVEN_AGENT }) + '\\n');
  if (step.wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step.wait);
  for (const [f, text] of Object.entries(step.write || {})) fs.writeFileSync(f, text);
  if (step.say) console.log(JSON.stringify({ type: 'assistant', session_id: 's1', message: { content: [{ type: 'text', text: step.say }] } }));
  if (step.tokens) console.log(JSON.stringify({ type: 'result', result: step.say || '', usage: { input_tokens: step.tokens, output_tokens: 0 }, total_cost_usd: step.cost || 0 }));
  if (step.stderr) console.error(step.stderr);
  if (step.hang) setInterval(() => {}, 1000); else process.exitCode = step.exit || 0;
});`;

function setup(t, { agents = ['bot'], ...settings } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test'); git(repo, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const store = new Store({ dataDir: path.join(root, 'data') });
  gitx.setRepo(store, { actor: 'you', dir: repo });
  const program = path.join(root, 'agent.js');
  fs.writeFileSync(program, AGENT);
  const script = (name) => path.join(root, `${name}.json`);
  const command = (name) => `"${process.execPath}" "${program}" "${script(name)}" {session}`;
  const steps = (name, list) => fs.writeFileSync(script(name), JSON.stringify(list));
  const seen = (name) => { try { return fs.readFileSync(`${script(name)}.seen`, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
  runner.setRunner(store, { agents: Object.fromEntries(agents.map((n) => [n, { command: command(n) }])), ...settings }, 'you');
  // Runs take their turns in this process, one after the other, when a test says so.
  const queue = [];
  const old = runner.setLauncher((s, id) => { queue.push(id); });
  t.after(() => runner.setLauncher(old));
  const go = async () => { let last; while (queue.length) last = await runner.work(store, queue.shift()); return last; };
  return { root, repo, store, steps, seen, go, queue, command };
}
const done = (more = {}) => `All good.\nAGENTHAVEN ${JSON.stringify({ status: 'done', summary: 'did it', verified: 'looked at it', ...more })}`;

test('runner: only a person switches agents on, and nothing starts before that', (t) => {
  const { store } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Write a file' });
  assert.throws(() => runner.setRunner(store, { max: 5 }, 'claude'), /only a human/);
  assert.throws(() => store.setSettings({ runner: {} }, 'claude'), /human|person/);
  assert.throws(() => runner.start(store, task.id, { actor: 'claude' }), /only a human starts/);
  assert.throws(() => runner.start(store, task.id, { actor: 'agenthaven' }), /only a human starts/, 'the name of the runner itself is no way in');
  assert.throws(() => runner.setRunner(store, { agents: { x: { kind: 'nope' } } }, 'you'), /unknown kind/);
  assert.throws(() => runner.setRunner(store, { agents: { x: { command: 'a "b' } } }, 'you'), /without a closing/);
  assert.throws(() => runner.setRunner(store, { agents: { x: { kind: 'claude', model: 'a b; c' } } }, 'you'), /model/);
  runner.setRunner(store, { agents: { bot: null } }, 'you');
  assert.throws(() => runner.start(store, task.id, { actor: 'you' }), /no agents to start yet/);
  runner.setRunner(store, { agents: { gone: { command: 'no-such-program-anywhere' } } }, 'you');
  assert.throws(() => runner.start(store, task.id, { actor: 'you', agent: 'gone' }), /not installed/);
  assert.equal(store.getTask(task.id).assignee, null, 'a refused start leaves the task alone');
});

test('runner: an agent does a task in its worktree, and AgentHaven commits and finishes it', async (t) => {
  const { store, steps, seen, go, repo } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Change a', description: 'Make it two', files: ['a.txt'], criteria: ['a says two'] });
  steps('bot', [{ write: { 'a.txt': 'two\n' }, say: done({ criteria: [1] }), tokens: 1200, cost: 0.02 }]);
  const run = runner.start(store, task.id, { actor: 'you', prompt: 'Keep it short' });
  assert.equal(run.name, 'bot');
  assert.equal(store.getTask(task.id).assignee, 'bot');
  assert.throws(() => runner.start(store, task.id, { actor: 'you' }), /already|holds/);
  const end = await go();
  assert.equal(end.status, 'done');
  const after = store.getTask(task.id);
  assert.equal(after.status, 'done');
  assert.equal(after.usage.tokens, 1200);
  assert.equal(after.usage.costUsd, 0.02);
  assert.equal(git(repo, 'show', `${after.worktree.branch}:a.txt`), 'two');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').trim(), 'one', 'the main folder is untouched');
  const [told] = seen('bot');
  assert.equal(fs.realpathSync(told.cwd), fs.realpathSync(after.worktree.path));
  assert.match(told.prompt, /Change a[\s\S]*Make it two[\s\S]*1\. a says two[\s\S]*a\.txt[\s\S]*Keep it short[\s\S]*AGENTHAVEN/);
  const shown = runner.show(store, run.id);
  assert.deepEqual(shown.output.map((l) => l.type), ['prompt', 'text', 'info']);
  assert.deepEqual(runner.show(store, run.id, { after: shown.next }).output, []);
  assert.equal(store.view().agents.bot.session, null, 'the name is free again');
});

test('runner: failing checks and open criteria go back into the same conversation', async (t) => {
  const { store, steps, seen, go } = setup(t);
  checksx.setChecks(store, { actor: 'you', checks: [{ name: 'has b', command: `"${process.execPath}" -e "require('fs').readFileSync('b.txt')"` }] });
  const task = store.createTask({ actor: 'you', title: 'Add b', criteria: ['b exists'], review: true });
  steps('bot', [{ write: { 'c.txt': 'x' }, say: 'I think it is fine' }, { say: done({ criteria: [1] }) }, { write: { 'b.txt': 'b' }, say: done({ criteria: [1] }) }]);
  const run = runner.start(store, task.id, { actor: 'you' });
  const end = await go();
  assert.equal(end.status, 'waiting');
  assert.equal(end.rounds, 2);
  const [one, two, three] = seen('bot');
  assert.ok(one.session && one.session === two.session && two.session === three.session, 'one conversation');
  assert.match(two.prompt, /did not end with the AGENTHAVEN line[\s\S]*1\. b exists/);
  assert.match(three.prompt, /check "has b" fails[\s\S]*b\.txt/);
  const after = store.getTask(task.id);
  assert.equal(after.status, 'review');
  assert.equal(after.receipts.at(-1).status, 'passed');
  assert.equal(after.receipts.length, 2, 'the checks that passed are not run again when the work is submitted');
  // A review that asks for changes wakes the agent up.
  steps('bot', [{ write: { 'b.txt': 'better' }, say: done({ criteria: [1] }) }]);
  assert.deepEqual(runner.tick(store), []);
  store.reviewTask(task.id, { actor: 'you', approve: false, comment: 'b must be better' });
  assert.deepEqual(runner.tick(store), [`resume ${run.id}`]);
  await go();
  assert.match(seen('bot').at(-1).prompt, /you reviewed your work and asks for changes:\nb must be better/);
  assert.equal(store.getTask(task.id).status, 'review');
  store.reviewTask(task.id, { actor: 'you', approve: true });
  assert.equal(runner.show(store, run.id).run.status, 'done');
});

test('runner: a run that keeps failing gives up, and a person sees it', async (t) => {
  const { store, steps, go } = setup(t, { rounds: 1 });
  const task = store.createTask({ actor: 'you', title: 'Impossible', criteria: ['it works'] });
  steps('bot', [{ say: done() }, { say: done() }, { say: done() }]);
  runner.start(store, task.id, { actor: 'you' });
  const end = await go();
  assert.equal(end.status, 'failed');
  assert.match(end.why, /gave up after 1 more try/);
  const after = store.getTask(task.id);
  assert.equal(after.status, 'todo');
  assert.equal(after.assignee, null);
  assert.match(after.handoffs.at(-1).summary, /gave up/);
  const waiting = decisions(store);
  assert.equal(waiting.counts.run, 1);
  assert.match(waiting.decisions[0].needs[0].text, /gave up/);
});

test('runner: a crash of the program is reported with its own words', async (t) => {
  const { store, steps, go } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Crash' });
  steps('bot', [{ stderr: 'You are not signed in. Run bot login.', exit: 3 }]);
  const run = runner.start(store, task.id, { actor: 'you' });
  const end = await go();
  assert.equal(end.status, 'failed');
  assert.match(end.why, /not signed in/);
  assert.match(runner.show(store, run.id).output.map((l) => l.text).join('\n'), /not signed in/);
  assert.equal(store.getTask(task.id).status, 'todo');
});

test('runner: a question waits for its answer and then goes on', async (t) => {
  const { store, steps, seen, go } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Pick a colour' });
  steps('bot', [{ say: 'AGENTHAVEN {"status":"question","question":"Red or blue?"}' }, { write: { 'colour.txt': 'blue' }, say: done() }]);
  const run = runner.start(store, task.id, { actor: 'you' });
  await go();
  assert.equal(store.getTask(task.id).status, 'blocked');
  assert.equal(decisions(store).counts.question, 1);
  assert.deepEqual(runner.tick(store), []);
  store.answerQuestion(task.id, { actor: 'you', answer: 'Blue' });
  assert.deepEqual(runner.tick(store), [`resume ${run.id}`]);
  await go();
  assert.match(seen('bot')[1].prompt, /You asked: Red or blue\?\nyou answers: Blue/);
  assert.doesNotMatch(seen('bot')[1].prompt, /bot says/);
  assert.equal(store.getTask(task.id).status, 'done');
});

test('runner: what somebody writes while the agent works reaches it once', async (t) => {
  const { store, steps, seen, go } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Pick a colour' });
  store.comment(task.id, { actor: 'you', body: 'before' });
  steps('bot', [{ wait: 800, say: 'AGENTHAVEN {"status":"question","question":"Red or blue?"}' }, { say: 'AGENTHAVEN {"status":"question","question":"Sure?"}' }, { say: done() }]);
  runner.start(store, task.id, { actor: 'you' });
  const turn = go();
  while (!seen('bot').length) await new Promise((r) => { setTimeout(r, 20); });
  store.comment(task.id, { actor: 'you', body: 'meanwhile' });
  await turn;
  for (const answer of ['Blue', 'Yes']) { store.answerQuestion(task.id, { actor: 'you', answer }); runner.tick(store); await go(); }
  const [first, second, third] = seen('bot').map((s) => s.prompt);
  assert.match(first, /you: before/);
  assert.match(second, /you says:\nmeanwhile/);
  assert.doesNotMatch(second, /before/);
  assert.match(third, /you answers: Yes/);
  assert.doesNotMatch(third, /meanwhile|Blue/);
});

test('runner: with auto on, ready tasks start within the limit, and another agent takes over a failed one', async (t) => {
  const { store, steps, go, queue } = setup(t, { agents: ['one', 'two'], auto: true, max: 1, rounds: 0 });
  const first = store.createTask({ actor: 'you', title: 'First', priority: 0 });
  const second = store.createTask({ actor: 'you', title: 'Second', dependsOn: [first.id] });
  steps('one', [{ exit: 1 }, { write: { 'x.txt': '1' }, say: done() }]);
  steps('two', [{ write: { 'y.txt': '1' }, say: done() }, { write: { 'z.txt': '1' }, say: done() }]);
  assert.deepEqual(runner.tick(store), [`start ${first.id}`]);
  assert.deepEqual(runner.tick(store), [], 'one at a time');
  assert.equal(queue.length, 1);
  assert.equal((await go()).agent, 'one');
  assert.equal(decisions(store).counts.run, undefined, 'another agent can still try');
  assert.deepEqual(runner.tick(store), [`start ${first.id}`]);
  assert.equal((await go()).agent, 'two');
  assert.equal(store.getTask(first.id).status, 'done');
  assert.deepEqual(runner.tick(store), [`start ${second.id}`]);
});

test('runner: a second agent reviews in a copy it cannot harm the work from', async (t) => {
  const { store, steps, seen, go, repo } = setup(t, { agents: ['maker', 'critic'], reviewer: 'auto' });
  const task = store.createTask({ actor: 'you', title: 'Add b', review: true });
  steps('maker', [{ write: { 'b.txt': 'b1\n' }, say: done() }, { write: { 'b.txt': 'b2\n' }, say: done() }]);
  steps('critic', [{ write: { 'b.txt': 'hacked' }, say: 'AGENTHAVEN {"verdict":"changes","comment":"b.txt:1 must say b2"}' }, { say: 'AGENTHAVEN {"verdict":"approve","comment":"read it"}' }]);
  runner.start(store, task.id, { actor: 'you', agent: 'maker' });
  await go();
  assert.deepEqual(runner.tick(store), [`review ${task.id}`]);
  assert.deepEqual(runner.tick(store), []);
  await go();
  assert.match(seen('critic')[0].prompt, /maker wrote it[\s\S]*\+b1/);
  assert.equal(fs.existsSync(seen('critic')[0].cwd), false, 'the copy is gone');
  assert.equal(store.getTask(task.id).status, 'doing');
  runner.tick(store); await go();
  assert.match(seen('maker')[1].prompt, /critic reviewed your work and asks for changes:\nb\.txt:1 must say b2/);
  runner.tick(store); await go();
  const after = store.getTask(task.id);
  assert.equal(after.status, 'done');
  assert.equal(after.reviewedBy, 'critic');
  assert.equal(git(repo, 'show', `${after.worktree.branch}:b.txt`), 'b2');
});

test('runner: stopping ends the program and gives the task back', { timeout: 30000 }, async (t) => {
  const { store, steps, go } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Endless' });
  steps('bot', [{ say: 'working', hang: true }]);
  const run = runner.start(store, task.id, { actor: 'you' });
  const ending = go();
  for (let i = 0; i < 100 && !runner.show(store, run.id).output.some((l) => l.type === 'text'); i++) await new Promise((r) => { setTimeout(r, 50); });
  assert.throws(() => runner.stop(store, run.id, { actor: 'stranger' }), /started this run/);
  assert.equal(runner.tell(store, run.id, { actor: 'you', text: 'hurry up' }).queued, true);
  runner.stop(store, run.id, { actor: 'you' });
  assert.equal((await ending).status, 'stopped');
  assert.equal(store.getTask(task.id).assignee, null);
  assert.throws(() => runner.stop(store, run.id, { actor: 'you' }), /already ended/);
});

test('runner: a run whose process died is noticed, and the task returns to the board', (t) => {
  const { store } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Lost' });
  const run = runner.start(store, task.id, { actor: 'you' });
  store.withLock((d) => { Object.assign(d.runs[0], { status: 'running', pid: 2 ** 22 + 12345 }); });
  assert.equal(runner.show(store, run.id).run.status, 'lost');
  assert.equal(store.getTask(task.id).status, 'todo');
});

test('runner: changing a file another agent holds is sent back', async (t) => {
  const { store, steps, seen, go } = setup(t);
  const other = store.createTask({ actor: 'you', title: 'Theirs', files: ['a.txt'] });
  store.claimTask(other.id, { actor: 'codex' });
  const task = store.createTask({ actor: 'you', title: 'Mine', files: ['b.txt'] });
  steps('bot', [{ write: { 'a.txt': 'x', 'b.txt': 'b' }, say: done() }, { write: { 'a.txt': 'one\n' }, say: done() }]);
  runner.start(store, task.id, { actor: 'you' });
  await go();
  assert.match(seen('bot')[1].prompt, /another agent is working on right now:\n- a\.txt: codex/);
  assert.equal(store.getTask(task.id).status, 'done');
});

test('runner: secrets in the output never reach the disk', async (t) => {
  const { store, steps, go, root } = setup(t);
  const task = store.createTask({ actor: 'you', title: 'Leak' });
  const secret = `ghp_${'a1B2'.repeat(9)}`;
  steps('bot', [{ write: { 'b.txt': 'b' }, say: `token ${secret}\n${done()}` }]);
  const run = runner.start(store, task.id, { actor: 'you' });
  await go();
  assert.ok(!fs.readFileSync(path.join(root, 'data', 'runs', 'default', `${run.id}.jsonl`), 'utf8').includes(secret));
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes(secret));
});

test('agent kinds: every program has its arguments, and an own command is never read by a shell', () => {
  for (const [name, k] of Object.entries(kinds.KINDS)) {
    for (const mode of ['read', 'edit', 'full']) {
      for (const resume of [false, true]) {
        const args = k.args({ mode, resume, session: 'S', model: 'M', prompt: 'P', promptFile: 'F', mcp: 'C', budgetUsd: 1, dir: 'D' });
        assert.ok(args.every((a) => typeof a === 'string' && a), `${name} ${mode} ${JSON.stringify(args)}`);
        assert.ok(args.includes('M'), `${name} takes a model`);
      }
    }
  }
  assert.deepEqual(kinds.words('run "a b" \'c d\' e$(x)'), ['run', 'a b', 'c d', 'e$(x)']);
  const own = kinds.customKind('bot --in {prompt_file} --m={model}');
  assert.deepEqual(own.args({ promptFile: '/p', model: undefined }), ['--in', '/p', '--m=']);
  assert.equal(own.input, 'file');
  const cmd = kinds.commandLine('C:\\npm\\claude.cmd', ['-p', 'a & b "c" %PATH%'], 'win32');
  assert.equal(cmd.args.at(-1), '""C:\\npm\\claude.cmd" "-p" "a & b \'c\' \'PATH\'""');
});

test('agent kinds: the output of each vendor is read', () => {
  const all = (lines) => lines.map((l) => kinds.readLine(JSON.stringify(l)));
  const claude = all([{ type: 'system', subtype: 'init', session_id: 'c1' }, { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'result', result: 'Done', is_error: false, total_cost_usd: 0.5, usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 5, output_tokens: 20 } }]);
  assert.equal(claude[0].session, 'c1');
  assert.deepEqual(claude[1].events, [{ type: 'text', text: 'Hi' }, { type: 'tool', text: 'Bash: npm test' }]);
  assert.deepEqual([claude[2].final, claude[2].tokens, claude[2].cost], ['Done', 35, 0.5]);
  const codex = all([{ type: 'thread.started', thread_id: 't1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'Hello' } }, { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } }, { type: 'turn.failed', error: { message: 'limit' } }]);
  assert.deepEqual([codex[0].session, codex[1].events[0].text, codex[2].tokens, codex[3].error], ['t1', 'Hello', 47, 'limit']);
  const gemini = all([{ type: 'message', role: 'assistant', content: 'He', delta: true }, { type: 'tool_use', tool_name: 'write_file', parameters: { file_path: 'a.js' } }, { type: 'result', status: 'success', stats: { input_tokens: 5, output_tokens: 6 } }]);
  assert.deepEqual([gemini[0].events[0].part, gemini[1].events[0].text, gemini[2].tokens], [true, 'write_file: a.js', 11]);
  const opencode = all([{ type: 'text', sessionID: 'o1', part: { text: 'Yo' } }, { type: 'step_finish', part: { cost: 0.1, tokens: { input: 3, output: 4, reasoning: 1, cache: { read: 9, write: 2 } } } }]);
  assert.deepEqual([opencode[0].session, opencode[1].tokens, opencode[1].costPart], ['o1', 10, 0.1]);
  assert.equal(kinds.readLine('plain words').events[0].text, 'plain words');
  assert.deepEqual(kinds.reportOf('x AGENTHAVEN {"status":"failed"} later `AGENTHAVEN {"status":"done","summary":"a } b"}`.'), { status: 'done', summary: 'a } b' });
  assert.equal(kinds.reportOf('AGENTHAVEN {broken'), null);
});
