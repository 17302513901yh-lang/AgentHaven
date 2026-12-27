'use strict';
// How long will the open work take, and how many agents are worth having?
//
// Plays the board forward many times with teams of different sizes: tasks wait
// for their dependencies and subtasks, two tasks that touch the same files never
// run together, and the next task is picked the way next_task picks it. How long
// a task takes is drawn from what finished tasks of the same kind took here.
//
// It is a forecast from this board's own history, not a promise: with little
// history it says so. It changes nothing, starts nobody and calls no model.
const { ValidationError, overlaps, ACTIVE } = require('./store');
const { schedule } = require('./schedule');
const performance = require('./performance');

const LIMITS = { tasks: 1000, agents: 100, sizes: 8, runs: 100, work: 60000 };
const SIZES = [1, 2, 3, 4, 6, 8];
const GUESS = 30; // minutes, for a board without any finished work
const ENOUGH = 3; // results before a kind of work speaks for itself
const LONGEST = 24 * 60; // an attempt that spans more than a day was mostly waiting

const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
const round = (x) => (x === null ? null : Math.round(x * 10) / 10);
// The same board gives the same forecast: a fixed, small random generator.
function dice(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// What finished work took, per kind and overall.
function history(list) {
  const minutes = new Map();
  const costs = new Map();
  const all = { minutes: [], costs: [] };
  const put = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };
  for (const a of list) {
    if (a.how !== 'done') continue;
    const m = (Date.parse(a.to) - Date.parse(a.from)) / 60000;
    const cost = a.alone && a.usage?.costUsd > 0 ? a.usage.costUsd : null;
    if (m > 0 && m <= LONGEST) { all.minutes.push(m); for (const x of a.areas) put(minutes, x, m); }
    if (cost !== null) { all.costs.push(cost); for (const x of a.areas) put(costs, x, cost); }
  }
  const pick = (map, fallback, task) => {
    const own = performance.areasOf(task).flatMap((x) => map.get(x) || []);
    return own.length >= ENOUGH ? { from: 'kind', list: own } : { from: fallback.length ? 'board' : 'guess', list: fallback };
  };
  return { minutes: (t) => pick(minutes, all.minutes, t), costs: (t) => pick(costs, all.costs, t), results: all.minutes.length };
}

// The open work as a plan: numbered nodes in pick order, with what each waits for and collides with.
function planOf(data, past, given) {
  const index = schedule(data.tasks, ACTIVE);
  const open = data.tasks.filter((t) => t.status !== 'done').sort(index.order);
  if (open.length > LIMITS.tasks) throw new ValidationError(`the board has ${open.length} open tasks; a simulation takes at most ${LIMITS.tasks}`);
  const at = new Map(open.map((t, i) => [t.id, i]));
  const nodes = open.map((t) => {
    const kids = index.children.get(t.id) || [];
    const source = given === undefined ? past.minutes(t) : { from: 'given', list: [given] };
    return { task: t, needs: new Set([...index.dependencies(t), ...kids].map((d) => at.get(d.id))), next: [], clash: [],
      parent: kids.length > 0, // a split task is only the sum of its subtasks
      left: ACTIVE.includes(t.status) && t.progress ? Math.max(0.05, 1 - t.progress / 100) : 1, source, cost: past.costs(t) };
  });
  nodes.forEach((n, i) => { for (const d of n.needs) nodes[d].next.push(i); });
  const withFiles = nodes.map((n, i) => i).filter((i) => nodes[i].task.files.length && !nodes[i].parent);
  for (let a = 0; a < withFiles.length; a++) {
    for (let b = a + 1; b < withFiles.length; b++) {
      const x = nodes[withFiles[a]];
      const y = nodes[withFiles[b]];
      if (x.task.files.some((f) => y.task.files.some((g) => overlaps(f, g)))) { x.clash.push(withFiles[b]); y.clash.push(withFiles[a]); }
    }
  }
  return nodes;
}

// One run with `size` agents. `minutes[i]` is what task i takes this time.
function play(nodes, minutes, size) {
  const waits = nodes.map((n) => n.needs.size);
  const running = []; // {i, end}
  const active = new Uint8Array(nodes.length);
  const ready = [];
  const add = (i) => { let k = ready.length; while (k && ready[k - 1] > i) k -= 1; ready.splice(k, 0, i); };
  let time = 0;
  let work = 0;
  let done = 0;
  let filesHeldUp = 0; // agent minutes idle only because the ready work touches files in use
  const finish = (i) => {
    done += 1;
    for (const j of nodes[i].next) if (--waits[j] === 0) { if (nodes[j].parent) finish(j); else add(j); }
  };
  const roots = nodes.map((n, i) => i).filter((i) => !waits[i]);
  for (const i of roots) if (nodes[i].parent) finish(i); else add(i);
  for (;;) {
    for (let k = 0; k < ready.length && running.length < size;) {
      const i = ready[k];
      if (nodes[i].clash.some((j) => active[j])) { k += 1; continue; }
      ready.splice(k, 1);
      active[i] = 1;
      work += minutes[i];
      running.push({ i, end: time + minutes[i] });
    }
    if (!running.length) break;
    const end = Math.min(...running.map((r) => r.end));
    filesHeldUp += Math.min(size - running.length, ready.length) * (end - time);
    time = end;
    for (let k = running.length - 1; k >= 0; k--) if (running[k].end <= end) { const [{ i }] = running.splice(k, 1); active[i] = 0; finish(i); }
  }
  return { time, work, done, filesHeldUp };
}

// The longest chain in minutes: no team, however large, is faster.
function chainOf(nodes, minutes) {
  const waits = nodes.map((n) => n.needs.size);
  const start = new Float64Array(nodes.length);
  const queue = nodes.map((n, i) => i).filter((i) => !waits[i]);
  let longest = 0;
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k];
    const end = start[i] + (nodes[i].parent ? 0 : minutes[i]);
    longest = Math.max(longest, end);
    for (const j of nodes[i].next) { start[j] = Math.max(start[j], end); if (--waits[j] === 0) queue.push(j); }
  }
  return longest;
}

function simulate(store, { agents, minutesPerTask, runs } = {}) {
  const sizes = agents === undefined ? SIZES : [...new Set([].concat(agents))].sort((a, b) => a - b);
  if (!sizes.length || sizes.length > LIMITS.sizes || sizes.some((n) => !Number.isInteger(n) || n < 1 || n > LIMITS.agents)) throw new ValidationError(`agents must be 1 to ${LIMITS.sizes} team sizes from 1 to ${LIMITS.agents}`);
  if (minutesPerTask !== undefined && !(typeof minutesPerTask === 'number' && minutesPerTask > 0 && minutesPerTask <= LONGEST)) throw new ValidationError(`minutesPerTask must be a number above 0, at most ${LONGEST}`);
  if (runs !== undefined && (!Number.isInteger(runs) || runs < 1 || runs > LIMITS.runs)) throw new ValidationError(`runs must be a whole number from 1 to ${LIMITS.runs}`);
  const { data, list } = performance.load(store);
  const past = history(list);
  const nodes = planOf(data, past, minutesPerTask);
  const tasks = nodes.filter((n) => !n.parent).length;
  if (!tasks) return { openTasks: 0, teams: [], suggested: null, why: 'There is no open work.', notes: [] };

  // Large boards get fewer runs, so an answer takes seconds.
  const times = minutesPerTask !== undefined ? 1 : runs || Math.max(10, Math.min(LIMITS.runs, Math.floor(LIMITS.work / (nodes.length * sizes.length))));
  const roll = dice(nodes.length * 7919 + 1);
  const draw = (n) => (n.source.list.length ? n.source.list[Math.floor(roll() * n.source.list.length)] : GUESS * (0.5 + 1.5 * roll())) * n.left;
  const results = sizes.map(() => ({ time: [], busy: [], held: [] }));
  const chains = [];
  let stuck = 0;
  for (let r = 0; r < times; r++) {
    const minutes = nodes.map(draw); // every team gets the same luck, so only the team differs
    chains.push(chainOf(nodes, minutes));
    sizes.forEach((size, k) => {
      const p = play(nodes, minutes, size);
      results[k].time.push(p.time);
      results[k].busy.push(p.time ? p.work / (p.time * size) : 1);
      results[k].held.push(p.filesHeldUp);
      stuck = nodes.length - p.done;
    });
  }
  const sorted = (l) => [...l].sort((a, b) => a - b);
  const teams = sizes.map((size, k) => {
    const t = sorted(results[k].time);
    return { agents: size, minutes: round(quantile(t, 0.5)), minutesLikely: round(quantile(t, 0.8)), busy: Math.round(quantile(sorted(results[k].busy), 0.5) * 100) / 100, heldUpByFiles: round(quantile(sorted(results[k].held), 0.5)) };
  });
  const best = Math.min(...teams.map((t) => t.minutes));
  const suggested = teams.find((t) => t.minutes <= best * 1.1);
  const larger = teams.find((t) => t.agents > suggested.agents);
  const from = { kind: 0, board: 0, guess: 0, given: 0 };
  for (const n of nodes) if (!n.parent) from[n.source.from] += 1;
  const priced = nodes.filter((n) => !n.parent && n.cost.list.length);
  const cost = priced.length ? priced.reduce((sum, n) => sum + quantile(sorted(n.cost.list), 0.5) * n.left, 0) : null;
  const certainty = minutesPerTask !== undefined ? 'given' : past.results >= 20 && from.kind >= tasks / 2 ? 'fair' : past.results >= 5 ? 'low' : 'guess';
  const notes = ['Machines, rate limits, reviews by people and work nobody has written down yet are not in it. Cost does not depend on the team size here.'];
  if (certainty === 'guess') notes.unshift(`Only ${past.results} finished task(s) to learn from: the minutes are a guess (15 to 60 per task). Compare the teams with each other; do not plan on the total.`);
  if (certainty === 'low') notes.unshift(`Based on ${past.results} finished task(s), ${from.kind} of ${tasks} open task(s) with a history of their own kind: a rough forecast.`);
  if (stuck) notes.unshift(`${stuck} task(s) can never start: they wait for each other in a circle. They are not in the forecast.`);
  return { openTasks: tasks, longestChainMinutes: round(quantile(sorted(chains), 0.5)), teams, suggested: suggested.agents,
    why: larger ? `${suggested.agents} agent(s): ${larger.agents} would save ${Math.max(0, Math.round((1 - larger.minutes / suggested.minutes) * 100))}% more time at most.` : `${suggested.agents} agent(s) is the largest team tried and still the fastest; try more.`,
    estimatedCostUsd: cost === null ? null : Math.round(cost * 100) / 100, tasksWithCost: priced.length, certainty, basis: from, finishedTasks: past.results, runs: times, stuck, notes };
}

module.exports = { simulate, play, chainOf, planOf, history, LIMITS };
