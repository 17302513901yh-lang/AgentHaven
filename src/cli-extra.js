'use strict';
// CLI verbs for reservations, stale work, the archive, links, board policy,
// webhooks, the landing queue and runs. Every command prints JSON, so scripts and agents without MCP can
// read the answer. Options are `name=value` words (ttl=60, task=<id>).
//
// Without --agent (or AGENTHAVEN_AGENT) a command acts as the person at this
// computer, like `agenthaven repo` and `agenthaven checks`.
const { reservations, stale, archive, links, policy, webhooks, landing, runner } = require('./board-extras');
const performance = require('./performance');
const { decisions } = require('./decisions');
const { simulate } = require('./simulate');
const { timeline } = require('./timeline');
const { ValidationError } = require('./store');

const COMMANDS = ['reserve', 'release', 'reservations', 'stale', 'archive', 'restore', 'relate', 'policy', 'dod', 'webhooks', 'land', 'performance', 'match', 'decisions', 'simulate', 'timeline', 'run', 'runs', 'runner', 'diff'];
// The `name=value` options of each command; any other word stays a word (a path, a DoD line).
const OPTIONS = {
  reserve: ['ttl', 'task'], release: ['task'], stale: ['limit'], archive: ['offset', 'limit'], policy: ['staleHours', 'archiveDays'], webhooks: ['events', 'secret'],
  decisions: ['limit'], simulate: ['agents', 'minutes'], timeline: ['agent', 'since', 'limit'], performance: ['agent', 'area', 'limit'], match: ['limit'],
  land: ['branch', 'mode', 'batch', 'auto', 'max', 'limit', 'offset'],
  run: ['with', 'prompt'], runs: ['task', 'limit', 'after'], diff: ['file'],
  runner: ['kind', 'command', 'model', 'mode', 'skills', 'parallel', 'max', 'auto', 'rounds', 'minutes', 'reviewer', 'start'],
};
// ... and of each `land` verb, with how many plain words it takes (the verb included).
const LAND = { run: [['max'], 1], status: [['limit', 'offset'], 1], queue: [['limit', 'offset'], 1], forecast: [['limit'], 1], remove: [[], 2], config: [['mode', 'branch', 'batch', 'auto'], 1] };

const HELP = `  agenthaven reserve <path|glob> ... [ttl=30] [task=<id>]    reserve files for a while (--agent name); prints JSON
  agenthaven release <reservation id | all | path|glob ...> [task=<id>]   end reservations early
  agenthaven reservations                                    file reservations in force
  agenthaven hook pre-commit                                 git hook: refuse a commit that touches files another agent holds
  agenthaven hook install-pre-commit [--agent name]          write that hook into the git repository you are in
  agenthaven stale                                           blocked and review tasks whose holder is gone
  agenthaven archive [<task id> | list [text] [offset=0] [limit=20]]   archive a done task, or list the archive
  agenthaven restore <task id>                               bring an archived task back
  agenthaven relate <task> <type> <other task> [remove]      link tasks: discovered-from, duplicates, supersedes, relates-to
  agenthaven decisions [limit=20]                            what waits for a person or the lead, most urgent first
  agenthaven timeline [<task id>] [agent=<name>] [since=<date>] [limit=200]   who did what and when, or one task step by step
  agenthaven simulate [agents=1,2,4] [minutes=<per task>]    how long the open work takes, and how many agents are worth having
  agenthaven performance [agent=<name>] [area=<skill>] [limit=20]   what each agent has shown it can do here
  agenthaven match <task id> [limit=5]                       who fits this task; a suggestion, nothing is assigned
  agenthaven policy [staleHours=72] [archiveDays=30]         human: show or set the board policy
  agenthaven dod [add <text> | remove <number> | clear]      human: the Definition of Done every new task gets
  agenthaven webhooks [add <url> [events=task.done,task.*] [allow-remote] | remove <id> | test <id>]   human: POST board events to a URL
  agenthaven land <task id> [branch=<name>]                  queue a finished task to land (--agent name); prints JSON
  agenthaven land run [max=<n>]                              merge the queue onto the target, check the merged result, land what is green
  agenthaven land status [limit=20] [offset=0]               the queue, what landed or failed and why, the last run
  agenthaven land forecast [limit=20]                        which branches in flight will collide, and who should land first
  agenthaven land remove <task id>                           take a task out of the queue
  agenthaven land config [mode=branch|fast-forward] [branch=<name>] [batch=8] [auto=on|off]   human: where green work goes
  agenthaven run <task id> [with=<agent>] [prompt=<text>]    start an agent on a task, in its own worktree; prints JSON
  agenthaven run review <task id> [with=<agent>]             let an agent review submitted work
  agenthaven run tell <run id> <text>                        steer a run, or let one that stopped go on
  agenthaven run stop <run id>                               stop a run; the task goes back to the board
  agenthaven runs [task=<id>] [limit=20] [open]              the runs, newest first
  agenthaven runs <run id> [follow]                          one run and its output; follow keeps reading until it ends
  agenthaven runner [max=2] [auto=on|off] [reviewer=auto|<agent>|off] [rounds=3] [minutes=60] [start=human|lead|agents]
                                                             human: which agents may run, and how much happens by itself
  agenthaven runner add <name> [kind=claude|codex|gemini|...] [model=<m>] [mode=edit|full] [skills=a,b] [parallel=1] [command="my-agent {prompt_file}"]
  agenthaven runner remove <name>                            human: an agent AgentHaven may start, or no longer
  agenthaven diff <task id> [file=<path>] [stat]             what a task changed`;

// Splits a command's `name=value` options from plain words.
function parse(words, allowed = []) {
  const opts = {};
  const rest = [];
  for (const w of words) {
    const m = w.match(/^([A-Za-z]+)=(.*)$/s);
    if (m && allowed.includes(m[1])) opts[m[1]] = m[2]; else rest.push(w);
  }
  return { opts, rest };
}
const whole = (text, name) => {
  if (!/^\d{1,6}$/.test(String(text))) throw new ValidationError(`${name} must be a whole number`);
  return Number(text);
};
const need = (value, usage) => { if (!value) throw new ValidationError(`usage: agenthaven ${usage}`); return value; };

// Prints the output of a run as it comes (on standard error, so the JSON on
// standard output stays readable) and answers with the run when it ends.
async function follow(s, id) {
  let after = 0;
  for (;;) {
    const r = runner.show(s, id, { after });
    for (const l of r.output) process.stderr.write(`${l.type === 'text' ? '' : `[${l.type}] `}${l.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')}\n`);
    after = r.next;
    if (!runner.LIVE.includes(r.run.status) && after >= r.lines) return r.run;
    if (!r.output.length) await new Promise((done) => { setTimeout(done, 500); });
  }
}

// Commands that only read, or act on, an existing board must not answer from a
// workspace whose name is a typo; bin/agenthaven.js passes its
// requireKnownWorkspace helper so they say what `status` and `board` say (#377).
// Commands that may create a workspace on purpose keep their behaviour.
const needsKnownWorkspace = (cmd, rest) => ['reserve', 'release', 'reservations', 'stale', 'restore', 'relate'].includes(cmd)
  || ['timeline', 'performance', 'decisions', 'simulate'].includes(cmd)
  || (cmd === 'archive' && (!rest.length || rest[0] === 'list'))
  || ['policy', 'dod', 'webhooks'].includes(cmd)
  || (cmd === 'land' && ['status', 'queue', 'config'].includes(rest[0]));

// Returns the value to print, or a promise of it.
function run(cmd, words, { store, agent, requireKnownWorkspace } = {}) {
  const { opts, rest } = parse(words, OPTIONS[cmd]);
  if (needsKnownWorkspace(cmd, rest)) requireKnownWorkspace?.();
  const s = store();
  const actor = agent || 'you';
  switch (cmd) {
    case 'reserve':
      need(rest.length, 'reserve <path|glob> ... [ttl=30] [task=<id>]');
      return reservations.reserve(s, { actor, paths: rest, ttlMinutes: opts.ttl === undefined ? undefined : whole(opts.ttl, 'ttl'), task: opts.task });
    case 'release': {
      if (!rest.length && !opts.task) need(null, 'release <reservation id | all | path|glob ...> [task=<id>]');
      if (rest.length === 1 && rest[0] === 'all') return reservations.release(s, { actor, all: true });
      if (rest.length === 1 && /^res_[0-9a-f]+$/.test(rest[0])) return reservations.release(s, { actor, id: rest[0] });
      return reservations.release(s, { actor, task: opts.task, paths: rest.length ? rest : undefined });
    }
    case 'reservations': return reservations.list(s, {});
    case 'stale': return stale.staleTasks(s, { limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
    case 'archive': {
      if (rest.length && rest[0] !== 'list') return archive.archiveTask(s, rest[0], { actor });
      return archive.listArchive(s, { query: rest.slice(1).join(' ') || undefined, offset: opts.offset === undefined ? 0 : whole(opts.offset, 'offset'), limit: opts.limit === undefined ? 20 : whole(opts.limit, 'limit') });
    }
    case 'restore': return archive.restoreTask(s, need(rest[0], 'restore <task id>'), { actor });
    case 'relate': {
      const usage = `relate <task> <${links.TYPES.join('|')}> <other task> [remove]`;
      return links.linkTasks(s, need(rest[0], usage), { actor, type: need(rest[1], usage), to: need(rest[2], usage), remove: rest[3] === 'remove' });
    }
    case 'policy': {
      const changes = {};
      if (opts.staleHours !== undefined) changes.staleHours = opts.staleHours;
      if (opts.archiveDays !== undefined) changes.archiveDays = opts.archiveDays;
      if (rest.length) throw new ValidationError(`unknown setting ${rest[0]}; use staleHours=<hours> or archiveDays=<days>`);
      return Object.keys(changes).length ? policy.setPolicy(s, changes, actor) : policy.getPolicy(s);
    }
    case 'dod': {
      const dod = policy.getPolicy(s).dod;
      if (!rest.length) return { dod };
      if (rest[0] === 'add') return policy.setPolicy(s, { dod: [...dod, need(rest.slice(1).join(' '), 'dod add <text>')] }, actor);
      if (rest[0] === 'clear') return policy.setPolicy(s, { dod: [] }, actor);
      if (rest[0] === 'remove') {
        const n = whole(need(rest[1], 'dod remove <number>'), 'the number');
        if (n < 1 || n > dod.length) throw new ValidationError(`there is no item ${n}; the Definition of Done has ${dod.length} item(s)`);
        return policy.setPolicy(s, { dod: dod.filter((_, i) => i !== n - 1) }, actor);
      }
      throw new ValidationError('usage: agenthaven dod [add <text> | remove <number> | clear]');
    }
    case 'webhooks': {
      // The stored list keeps its secrets; `list` hides them.
      const current = () => (Array.isArray(s.getSettings().webhooks) ? s.getSettings().webhooks : []).map(({ secret, ...h }) => h);
      if (!rest.length || rest[0] === 'list') return { webhooks: webhooks.list(s) };
      if (rest[0] === 'add') {
        const url = need(rest[1], 'webhooks add <url> [events=task.done,task.*] [allow-remote]');
        const hook = { url, allowRemote: rest.includes('allow-remote'), ...(opts.events ? { events: opts.events.split(',').map((e) => e.trim()).filter(Boolean) } : {}), ...(opts.secret ? { secret: opts.secret } : {}) };
        return webhooks.set(s, [...current(), hook], actor);
      }
      if (rest[0] === 'remove') {
        const id = need(rest[1], 'webhooks remove <id>');
        if (!current().some((h) => h.id === id)) throw new ValidationError(`webhook ${id} not found`);
        return webhooks.set(s, current().filter((h) => h.id !== id), actor);
      }
      if (rest[0] === 'test') return webhooks.test(s, need(rest[1], 'webhooks test <id>'));
      throw new ValidationError('usage: agenthaven webhooks [add <url> [events=a,b] [allow-remote] | remove <id> | test <id>]');
    }
    case 'land': {
      const usage = 'land <task id> [branch=<name>] | run [max=<n>] | status | forecast | remove <task id> | config [mode=branch|fast-forward] [branch=<name>] [batch=8] [auto=on|off]';
      const verb = need(rest[0], usage);
      // A misspelt option or a stray word is refused, never ignored: `run mx=1` must not land the whole queue.
      const [allowed, words] = LAND[verb] || [['branch'], 1];
      if (rest.length > words) throw new ValidationError(`unknown word ${rest[words]} for land ${LAND[verb] ? verb : '<task id>'}; usage: agenthaven ${usage}`);
      const other = Object.keys(opts).find((k) => !allowed.includes(k));
      if (other) throw new ValidationError(`${other}= does not go with land ${LAND[verb] ? verb : '<task id>'}; usage: agenthaven ${usage}`);
      const taskId = (ref) => (/^land_[0-9a-f]+$/.test(ref) ? ref : require('./cli').resolveId(s, ref));
      if (verb === 'run') { const report = landing.runTrain(s, { actor, max: opts.max === undefined ? undefined : whole(opts.max, 'max') }); return { ok: !report.running && !report.stopped && !report.conflicts?.length && !report.failed?.length, ...report }; }
      if (verb === 'status' || verb === 'queue') return landing.status(s, { limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit'), offset: opts.offset === undefined ? undefined : whole(opts.offset, 'offset') });
      if (verb === 'forecast') return landing.forecast(s, { limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
      if (verb === 'remove') return landing.dequeue(s, taskId(need(rest[1], 'land remove <task id>')), { actor });
      if (verb === 'config') {
        const changes = {};
        if (opts.mode !== undefined) changes.mode = opts.mode;
        if (opts.branch !== undefined) changes.branch = opts.branch;
        if (opts.batch !== undefined) changes.batch = whole(opts.batch, 'batch');
        if (opts.auto !== undefined) {
          if (!['on', 'off', 'true', 'false'].includes(opts.auto)) throw new ValidationError('auto must be on or off');
          changes.auto = opts.auto === 'on' || opts.auto === 'true';
        }
        return Object.keys(changes).length ? landing.setLanding(s, changes, actor) : landing.settingsOf(s);
      }
      return landing.enqueue(s, taskId(verb), { actor, branch: opts.branch });
    }
    case 'run': {
      const usage = 'run <task id> [with=<agent>] [prompt=<text>] | review <task id> [with=<agent>] | tell <run id> <text> | stop <run id>';
      const [verb, ...more] = rest;
      need(verb, usage);
      const only = (n) => { if (rest.length > n) throw new ValidationError(`unknown word ${rest[n]}; usage: agenthaven ${usage}`); };
      if (verb === 'stop') { only(2); return runner.stop(s, need(more[0], 'run stop <run id>'), { actor }); }
      if (verb === 'tell') return runner.tell(s, need(more[0], 'run tell <run id> <text>'), { actor, text: more.slice(1).join(' ') });
      const review = verb === 'review';
      only(review ? 2 : 1);
      const task = require('./cli').resolveId(s, need(review ? more[0] : verb, usage));
      return review ? runner.startReview(s, task, { actor, agent: opts.with }) : runner.start(s, task, { actor, agent: opts.with, prompt: opts.prompt });
    }
    case 'runs': {
      const one = rest.find((w) => /^run_/.test(w));
      const stray = rest.find((w) => w !== one && w !== (one ? 'follow' : 'open'));
      if (stray) throw new ValidationError(`unknown word ${stray}; usage: agenthaven runs [task=<id>] [limit=20] [open] | runs <run id> [follow]`);
      const limit = opts.limit === undefined ? undefined : whole(opts.limit, 'limit');
      if (!one) return runner.list(s, { task: opts.task && require('./cli').resolveId(s, opts.task), open: rest.includes('open'), limit });
      if (!rest.includes('follow')) return runner.show(s, one, { after: opts.after === undefined ? undefined : whole(opts.after, 'after'), limit });
      return follow(s, one);
    }
    case 'runner': {
      const onOff = (v, name) => { if (!['on', 'off', 'true', 'false'].includes(v)) throw new ValidationError(`${name} must be on or off`); return v === 'on' || v === 'true'; };
      const own = ['kind', 'command', 'model', 'mode', 'skills', 'parallel'];
      const adding = rest[0] === 'add';
      const wrong = Object.keys(opts).find((k) => own.includes(k) !== adding);
      if (wrong && rest[0] !== undefined) throw new ValidationError(`${wrong}= does not go with runner ${rest[0]}`);
      if (wrong) throw new ValidationError(`${wrong}= belongs to an agent: agenthaven runner add <name> ${wrong}=…`);
      if (adding) {
        const name = need(rest[1], 'runner add <name> [kind=claude] [model=…] [mode=edit|full] [skills=a,b] [parallel=1] [command="…"]');
        return runner.setRunner(s, { agents: { [name]: { ...opts, ...(opts.skills !== undefined ? { skills: opts.skills.split(',') } : {}) } } }, actor);
      }
      if (rest[0] === 'remove') {
        const name = need(rest[1], 'runner remove <name>');
        if (!Object.hasOwn(runner.settingsOf(s).agents, name)) throw new ValidationError(`there is no agent named ${name}`);
        return runner.setRunner(s, { agents: { [name]: null } }, actor);
      }
      if (rest.length) throw new ValidationError(`unknown word ${rest[0]}; usage: agenthaven runner [add <name> …] [remove <name>] [max=2] [auto=on|off] [reviewer=auto|<agent>|off] [rounds=3] [minutes=60] [start=human|lead|agents]`);
      const changes = { ...opts };
      if (opts.auto !== undefined) changes.auto = onOff(opts.auto, 'auto');
      if (opts.reviewer === 'off') changes.reviewer = null;
      return Object.keys(changes).length ? runner.setRunner(s, changes, actor) : runner.describe(s);
    }
    case 'diff': {
      const stray = rest.slice(1).find((w) => w !== 'stat');
      if (stray) throw new ValidationError(`unknown word ${stray}; usage: agenthaven diff <task id> [file=<path>] [stat]`);
      return require('./diff').taskDiff(s, require('./cli').resolveId(s, need(rest[0], 'diff <task id> [file=<path>] [stat]')), { file: opts.file, stat: rest.includes('stat') });
    }
    case 'timeline': return timeline(s, { task: rest[0] === undefined ? undefined : require('./cli').resolveId(s, rest[0]), agent: opts.agent, since: opts.since, limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
    case 'simulate': return simulate(s, { agents: opts.agents === undefined ? undefined : opts.agents.split(',').map((n) => whole(n, 'agents')), minutesPerTask: opts.minutes === undefined ? undefined : whole(opts.minutes, 'minutes') });
    case 'decisions': return decisions(s, { limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
    case 'performance': return performance.report(s, { agent: opts.agent, area: opts.area, limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
    case 'match': return performance.match(s, require('./cli').resolveId(s, need(rest[0], 'match <task id> [limit=5]')), { limit: opts.limit === undefined ? undefined : whole(opts.limit, 'limit') });
    default: throw new ValidationError(`unknown command ${cmd}`);
  }
}

module.exports = { run, parse, COMMANDS, HELP };
