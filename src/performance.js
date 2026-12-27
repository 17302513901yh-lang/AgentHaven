'use strict';
// What each agent has shown it can do here, and who fits a task.
//
// Everything comes from this board's own log: claims, reviews, checks, landings
// and expired leases. An agent's description of itself counts for nothing, and no
// model is asked. Two corrections keep small numbers honest:
// - few results pull a score towards the average (PRIOR imaginary average ones);
// - a result is compared with what everyone achieves in the same area, so an
//   agent is not punished for taking the work that usually goes wrong.
//
// It ranks and explains. It never assigns a task, starts an agent or calls a model.
const path = require('node:path');
const { Store, ValidationError, ConflictError, ACTIVE } = require('./store');

const LIMITS = { agents: 20, max: 100, areas: 8 };
const PRIOR = 4;
const ONLINE_MS = 10 * 60 * 1000;
// What one finished or failed attempt is worth.
const WORTH = { clean: 1, corrected: 0.5, broke: 0, expired: 0 };

const base = (name) => String(name).replace(/#\d+$/, ''); // claude-code#2 is another window of the same agent
const round = (x, n = 2) => (x === null ? null : Math.round(x * 10 ** n) / 10 ** n);
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
function median(list) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// The kinds of work a task is: its skills, or the folder of its files, or "general".
function areasOf(task) {
  if (task.skills?.length) return task.skills.map((s) => `skill:${s}`);
  const dirs = new Set((task.files || []).map((f) => (f.includes('/') ? path.posix.dirname(f).split('/').slice(0, 2).join('/') : f)));
  return dirs.size ? [...dirs].slice(0, 3).map((d) => `files:${d}`) : ['general'];
}

// Walks the log once and turns it into attempts: who held which task, how it ended.
// With `open`, work that is still going on is in the list too, without an end.
function attempts(data, archived = [], { open = false, tasks = new Map([...archived, ...data.tasks].map((t) => [t.id, t])) } = {}) {
  const held = new Map(); // task -> the attempt going on
  const last = new Map(); // task -> the attempt that finished it
  const holders = new Map(); // task -> everyone who held it
  const out = [];
  const start = (id, agent, at) => {
    const now = held.get(id);
    if (now?.agent === agent) return;
    held.set(id, { task: id, agent, from: at, sentBack: 0, checksFailed: 0 });
    if (!holders.has(id)) holders.set(id, new Set());
    holders.get(id).add(base(agent));
  };
  const end = (id, how, at) => {
    const a = held.get(id);
    if (!a) return;
    held.delete(id);
    out.push(Object.assign(a, { how, to: at }));
    if (how === 'done') last.set(id, a);
  };
  for (const e of data.log) {
    const id = e.ref;
    const d = e.detail && typeof e.detail === 'object' ? e.detail : {};
    if (e.action === 'task.claimed') start(id, e.actor, e.at);
    else if (e.action === 'task.changes_requested') { if (held.has(id)) held.get(id).sentBack += 1; }
    else if (e.action === 'checks.failed') { if (held.has(id)) held.get(id).checksFailed += 1; }
    else if (e.action === 'task.lease_expired') end(id, 'expired', e.at);
    else if (e.action === 'task.done') end(id, 'done', e.at);
    else if (e.action === 'landing.failed') { if (last.has(id)) last.get(id).broke = true; }
    else if (e.action === 'task.handoff') { end(id, 'passed on', e.at); if (d.to) start(id, d.to, e.at); }
    else if (e.action === 'task.updated' && Object.hasOwn(d, 'assignee')) { if (held.get(id)?.agent !== d.assignee) end(id, 'passed on', e.at); if (d.assignee) start(id, d.assignee, e.at); }
  }
  if (open) for (const [id, a] of held) if (tasks.get(id)?.assignee === a.agent && tasks.get(id).status !== 'done') out.push(Object.assign(a, { how: 'busy', to: null }));
  for (const a of out) {
    const t = tasks.get(a.task);
    a.areas = t ? areasOf(t) : ['general'];
    a.alone = holders.get(a.task).size === 1; // only then is the task's cost this agent's cost
    a.usage = t?.usage || null;
    a.result = a.how === 'expired' ? 'expired' : a.how !== 'done' ? null : a.broke ? 'broke' : a.sentBack || a.checksFailed ? 'corrected' : 'clean';
  }
  return out;
}

// Scores one agent's judged attempts against what everybody achieves in the same areas.
function scorer(all) {
  const judged = all.filter((a) => a.result);
  const byArea = new Map();
  for (const a of judged) for (const area of a.areas) { if (!byArea.has(area)) byArea.set(area, []); byArea.get(area).push(WORTH[a.result]); }
  const overall = judged.length ? mean(judged.map((a) => WORTH[a.result])) : 0.5;
  // An area with few results is itself pulled towards the average of the board.
  const expected = (areas) => mean(areas.map((area) => { const v = byArea.get(area) || []; return (v.reduce((x, y) => x + y, 0) + PRIOR * overall) / (v.length + PRIOR); }));
  const score = (list) => {
    const n = list.length;
    const above = list.reduce((sum, a) => sum + WORTH[a.result] - expected(a.areas), 0);
    return Math.min(1, Math.max(0, overall + above / (n + PRIOR)));
  };
  return { overall, score, judged };
}

const confidence = (n) => (n >= 15 ? 'high' : n >= 5 ? 'medium' : n ? 'low' : 'none');

function row(list, score) {
  const judged = list.filter((a) => a.result);
  const count = (r) => judged.filter((a) => a.result === r).length;
  const done = list.filter((a) => a.how === 'done');
  const costs = done.filter((a) => a.alone && a.usage?.costUsd > 0).map((a) => a.usage.costUsd);
  const tokens = done.filter((a) => a.alone && a.usage?.tokens > 0).map((a) => a.usage.tokens);
  return {
    score: round(score(judged)), confidence: confidence(judged.length), results: judged.length,
    clean: count('clean'), corrected: count('corrected'), broke: count('broke'), expired: count('expired'),
    passedOn: list.filter((a) => a.how === 'passed on').length,
    sentBack: list.reduce((n, a) => n + a.sentBack, 0),
    medianMinutes: round(median(done.map((a) => (Date.parse(a.to) - Date.parse(a.from)) / 60000)), 1),
    medianCostUsd: round(median(costs), 4), medianTokens: round(median(tokens), 0),
  };
}

function load(store, { open } = {}) {
  const data = store.fresh();
  let archived = [];
  let note = null;
  try { archived = require('./archive').all(store); } catch (err) { note = err.code === 'DAMAGED' ? 'The archive could not be read; archived tasks count as "general" work.' : null; if (!note) throw err; }
  const tasks = new Map([...archived, ...data.tasks].map((t) => [t.id, t]));
  return { data, list: attempts(data, archived, { open, tasks }), note, tasks };
}

const NOTES = [
  'Score: 1 = accepted at once, 0.5 = after corrections or failed checks, 0 = claim expired or broke the target when landing. Pulled towards the board average while results are few, and compared with what everyone achieves in the same area.',
  'From the log of this board only (its last 5,000 events). Tasks passed on to others are counted but not judged.',
];

function report(store, { agent, area, limit = LIMITS.agents } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.max) throw new ValidationError(`limit must be a whole number from 1 to ${LIMITS.max}`);
  for (const [k, v] of Object.entries({ agent, area })) if (v !== undefined && (typeof v !== 'string' || !v.trim() || v.length > 200)) throw new ValidationError(`${k} must be 1 to 200 characters`);
  const { data, list, note } = load(store);
  const { score, overall, judged } = scorer(list);
  const wanted = area && (area.includes(':') || area === 'general' ? area : `skill:${area.toLowerCase()}`);
  const byAgent = new Map();
  for (const a of list) {
    if (agent && base(a.agent) !== base(agent)) continue;
    if (wanted && !a.areas.includes(wanted)) continue;
    const name = base(a.agent);
    if (!byAgent.has(name)) byAgent.set(name, []);
    byAgent.get(name).push(a);
  }
  const agents = [...byAgent].map(([name, mine]) => {
    const areas = new Map();
    for (const a of mine) for (const x of a.areas) { if (!areas.has(x)) areas.set(x, []); areas.get(x).push(a); }
    const known = data.agents[name];
    return { agent: name, vendor: known?.vendor || null, model: known?.model || null, ...row(mine, score),
      areas: [...areas].map(([x, l]) => ({ area: x, ...row(l, score) })).filter((x) => x.results).sort((x, y) => y.results - x.results).slice(0, LIMITS.areas)
        .map(({ area: x, score: v, confidence: c, results, medianMinutes, medianCostUsd }) => ({ area: x, score: v, confidence: c, results, medianMinutes, medianCostUsd })) };
  }).sort((x, y) => y.score - x.score || y.results - x.results);
  return { boardAverage: judged.length ? round(overall) : null, results: judged.length, agents: agents.slice(0, limit), total: agents.length, notes: note ? [...NOTES, note] : NOTES };
}

// Ranks the known agents for one task: first who may take it, then who did this kind of work well.
function match(store, id, { limit = 5 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.max) throw new ValidationError(`limit must be a whole number from 1 to ${LIMITS.max}`);
  const { data, list, note } = load(store);
  const task = Store.findTask(data, id);
  const { score } = scorer(list);
  const areas = areasOf(task);
  const t0 = store.now();
  const waits = [];
  if (task.status === 'done') waits.push('the task is done');
  if (task.assignee) waits.push(`${task.assignee} holds it`);
  const open = Store.depsOpen(data, task);
  if (open.length) waits.push(`it waits on ${open.slice(0, 3).map((d) => d.id).join(', ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}`);
  if (data.tasks.some((t) => t.parent === task.id && t.status !== 'done')) waits.push('it is split: match its subtasks');

  const candidates = Object.values(data.agents).filter((a) => a.kind !== 'human').map((a) => {
    const blockers = [];
    const missing = task.skills.filter((s) => !(a.skills || []).includes(s));
    if (missing.length) blockers.push(`does not list the skill ${missing.join(', ')}`);
    if (!(t0 - Date.parse(a.lastSeen || 0) < ONLINE_MS)) blockers.push('is offline');
    try { Store.assertFilesFree(data, id, a.name, task.files); } catch (err) { if (!(err instanceof ConflictError)) throw err; blockers.push(`its files are in use: ${err.message}`); }
    const mine = list.filter((x) => base(x.agent) === base(a.name));
    const here = mine.filter((x) => x.areas.some((y) => areas.includes(y)));
    const inArea = row(here, score);
    const overall = row(mine, score);
    const busy = data.tasks.filter((t) => t.assignee === a.name && ACTIVE.includes(t.status)).length;
    // Results in this kind of work count fully, other results for a quarter; every task in hand costs a little.
    const weight = inArea.results + PRIOR;
    const fit = (inArea.score * weight + overall.score * overall.results * 0.25) / (weight + overall.results * 0.25) - Math.min(0.3, busy * 0.1);
    return { agent: a.name, vendor: a.vendor || null, model: a.model || null, canTake: !blockers.length, blockers, fit: round(Math.max(0, fit)), inHand: busy,
      record: { score: inArea.score, confidence: inArea.confidence, results: inArea.results, medianMinutes: inArea.medianMinutes, medianCostUsd: inArea.medianCostUsd } };
  }).sort((x, y) => y.canTake - x.canTake || y.fit - x.fit || (x.record.medianCostUsd ?? Infinity) - (y.record.medianCostUsd ?? Infinity) || x.agent.localeCompare(y.agent));

  const best = !waits.length && candidates[0]?.canTake ? candidates[0] : null;
  const rival = best && candidates[1]?.canTake ? candidates[1] : null;
  const why = !best ? (waits.length ? `Nobody can take it now: ${waits.join('; ')}.` : 'No agent on the board can take it now; the blockers say why.')
    : best.record.results < 5 ? `${best.agent} can take it, but there is little evidence yet (${best.record.results} result(s) in ${areas.join(', ')}): treat this as a guess.`
      : rival && best.fit - rival.fit < 0.05 ? `${best.agent} and ${rival.agent} are about equal here; let cost or availability decide.`
        : `${best.agent} did this kind of work best: ${best.record.results} results in ${areas.join(', ')}, score ${best.record.score}.`;
  return { task: { id: task.id, title: task.title, areas }, suggested: best ? best.agent : null, why, candidates: candidates.slice(0, limit), total: candidates.length,
    note: `A suggestion only: nothing was assigned and no agent was started. Hand over with handoff_task or let the agent claim it.${note ? ` ${note}` : ''}` };
}

module.exports = { report, match, attempts, areasOf, load, LIMITS, WORTH };
