'use strict';
// The decisions that wait for a person (or the lead), in one list.
//
// An agent team stops on questions, reviews, budgets, escalations, quarantined
// notes, runs that gave up and a landing queue that cannot go on. Each has its own place on the
// board; this puts them together, one entry per task however many things are open
// on it, with the ones that hold up the most work first. It reads only: every
// entry says which existing call decides it.
const { Store, ValidationError } = require('./store');
const runner = require('./runner');

const LIMITS = { page: 20, max: 100, text: 500 };
const clip = (s, n = LIMITS.text) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const NOBODY = new Set(['humans', 'anyone', 'everyone']);

// How many unfinished tasks wait for each task, directly or through others.
function waiting(tasks) {
  const next = new Map();
  const edge = (from, to) => { if (!next.has(from)) next.set(from, []); next.get(from).push(to); };
  for (const t of tasks) {
    if (t.status === 'done') continue;
    for (const d of t.dependsOn) edge(d, t.id);
    if (t.parent) edge(t.id, t.parent); // a split task waits for its subtasks
  }
  return (id) => {
    const seen = new Set([id]);
    const todo = [id];
    while (todo.length) for (const n of next.get(todo.pop()) || []) if (!seen.has(n)) { seen.add(n); todo.push(n); }
    return seen.size - 1;
  };
}

function reviewOf(data, task) {
  const open = task.criteria.filter((c) => !c.done).map((c) => c.text);
  let refused = open.length ? `${open.length} acceptance criteria are still open` : null;
  if (!refused) try { Store.assertVerified(data, task); } catch (err) { refused = err.message; }
  const receipt = task.receipts?.at(-1);
  return { by: task.assignee, verification: clip(task.verification), checks: receipt ? receipt.status : null, openCriteria: open.slice(0, 5).map((c) => clip(c, 200)),
    protectedPaths: (task.protectedTouched || []).slice(0, 5), approvals: `${task.approvals.length} of ${task.reviewsRequired}`, cannotApproveYet: refused };
}

function decisions(store, { limit = LIMITS.page } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.max) throw new ValidationError(`limit must be a whole number from 1 to ${LIMITS.max}`);
  const data = store.fresh();
  const blocks = waiting(data.tasks);
  const list = [];
  for (const t of data.tasks) {
    if (t.status === 'done') continue;
    const needs = [];
    let since = null;
    const add = (at, need) => { needs.push(need); if (at && (!since || at < since)) since = at; };
    const over = t.status === 'blocked' && Store.overBudget(t);
    if (over) add(t.updatedAt, { kind: 'budget', text: `Over budget: ${over}`, used: t.usage, budget: t.budget, decide: 'raise the budget (update_task) or stop the task' });
    for (const q of t.questions) {
      const person = NOBODY.has(q.to) || Store.isHumanName(data, q.to) || q.to === data.settings.lead;
      // A question for anyone is a decision only while it holds the task up.
      if (!q.answer && person && (q.to !== 'anyone' || t.status === 'blocked')) add(q.at, { kind: 'question', question: q.id, from: q.from, text: clip(q.text), decide: 'answer_question' });
    }
    // A review another agent was asked for is that agent's job, unless only a person may approve it.
    const human = t.protectedTouched?.length > 0;
    if (t.status === 'review' && (human || !t.reviewer || Store.isHumanName(data, t.reviewer) || t.reviewer === data.settings.lead)) {
      add(t.updatedAt, { kind: 'review', text: human ? 'Changes protected paths: only a person may approve' : 'Ready for review', humanOnly: human, ...reviewOf(data, t), decide: 'review_task' });
    }
    if (t.escalated) add(t.escalated.at, { kind: 'escalation', text: clip(t.escalated.reason), decide: 'resolve_escalation' });
    const gone = t.escalated ? null : runner.gaveUp(store, data, t);
    if (gone) add(gone.endedAt, { kind: 'run', run: gone.id, from: gone.name || gone.agent, text: clip(`${gone.name || gone.agent} stopped without finishing: ${gone.why}`), decide: 'start another agent on it (run_agent), change the task, or do it yourself' });
    if (needs.length) list.push({ task: { id: t.id, title: t.title, status: t.status, priority: t.priority, assignee: t.assignee, version: t.version }, blocks: blocks(t.id), since, needs });
  }
  const lastRun = data.landing?.runs?.at(-1);
  if (lastRun?.stopped && data.landing.queue?.length) {
    // A run keeps only the reason; the sentence for people is in the log.
    const why = lastRun.detail || data.log.findLast((e) => e.action === 'landing.stopped')?.detail || lastRun.stopped;
    list.push({ task: null, blocks: data.landing.queue.length, since: lastRun.finishedAt || lastRun.startedAt || null, needs: [{ kind: 'landing', text: `The landing queue stopped: ${clip(why)}`, humanOnly: true, decide: 'fix the target, then agenthaven land run' }] });
  }
  for (const n of data.notes) {
    if (n.quarantined) list.push({ task: null, blocks: 0, since: n.createdAt || null, needs: [{ kind: 'quarantine', note: n.id, from: n.author, text: clip(n.title, 200), reasons: [].concat(n.quarantined).map(String).slice(0, 5), humanOnly: true, decide: 'release or remove the note in the dashboard' }] });
  }
  // Urgent work first, then whatever holds up the most, then the longest wait.
  const rank = (d) => (d.task ? d.task.priority : d.blocks ? 1 : 4);
  list.sort((a, b) => rank(a) - rank(b) || b.blocks - a.blocks || String(a.since || '').localeCompare(String(b.since || '')));
  const counts = {};
  for (const d of list) for (const n of d.needs) counts[n.kind] = (counts[n.kind] || 0) + 1;
  return { decisions: list.slice(0, limit), total: list.length, counts, hint: list.length ? 'Most urgent first; blocks is how many unfinished tasks wait for it.' : 'Nothing waits for a decision.' };
}

module.exports = { decisions, waiting, LIMITS };
