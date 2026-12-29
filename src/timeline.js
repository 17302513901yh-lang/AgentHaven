'use strict';
// What happened, afterwards: who worked on which task and when, how it ended, and
// for one task every step with what came of it (progress, checks, reviews,
// handoffs, landing). Read from the log and the task itself; nothing is guessed,
// and what the log no longer holds (it keeps 5,000 events) is said to be missing.
const { ValidationError, NotFoundError } = require('./store');
const performance = require('./performance');

const LIMITS = { spans: 200, max: 500, steps: 200, text: 300 };
const clip = (s, n = LIMITS.text) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

const WORDS = {
  'task.created': 'created', 'task.claimed': 'claimed', 'task.progress': 'reported progress', 'task.updated': 'changed the task', 'task.commented': 'commented',
  'task.question': 'asked', 'task.answered': 'answered', 'task.handoff': 'handed over', 'task.split': 'split into subtasks', 'task.worktree': 'made a worktree',
  'task.review_requested': 'asked for review', 'task.changes_requested': 'sent back', 'task.approval': 'approved', 'task.approved': 'approved', 'task.done': 'done',
  'task.lease_expired': 'claim expired', 'task.lease_grace': 'got extra time after a silence', 'task.escalated': 'escalated', 'task.escalation_resolved': 'resolved the escalation',
  'task.budget_exceeded': 'over budget', 'task.stale': 'gone stale', 'checks.started': 'checks started', 'checks.passed': 'checks passed', 'checks.failed': 'checks failed', 'run.started': 'started', 'run.ended': 'run ended', 'run.failed': 'run failed', 'run.stopped': 'stopped',
  'criterion.checked': 'ticked', 'criterion.unchecked': 'unticked', 'landing.queued': 'queued to land', 'landing.landed': 'landed', 'landing.failed': 'broke the checks when landing', 'landing.conflict': 'conflicted when landing',
};

function detailOf(e) {
  const d = e.detail;
  if (d === null || d === undefined) return '';
  if (typeof d !== 'object') return e.action === 'task.created' || e.action === 'task.claimed' ? '' : clip(d);
  if (e.action === 'task.progress') return clip([d.progress === null || d.progress === undefined ? '' : `${d.progress}%`, d.message].filter(Boolean).join(' · '));
  if (e.action === 'task.handoff') return clip(`${d.to ? `to ${d.to}` : 'back to the board'}${d.summary ? `: ${d.summary}` : ''}`);
  if (e.action === 'task.question') return clip(`${d.to}: ${d.question}`);
  if (e.action === 'task.lease_expired') return clip(d.from);
  if (e.action === 'task.done') return '';
  return clip(Object.entries(d).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(', '));
}

const iso = (v, name) => {
  if (v === undefined) return undefined;
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) throw new ValidationError(`${name} must be a date, e.g. 2026-01-31T09:00:00Z`);
  return t;
};

function timeline(store, { task, agent, since, limit } = {}) {
  const take = limit === undefined ? LIMITS.spans : limit;
  if (!Number.isInteger(take) || take < 1 || take > LIMITS.max) throw new ValidationError(`limit must be a whole number from 1 to ${LIMITS.max}`);
  for (const [k, v] of Object.entries({ task, agent })) if (v !== undefined && (typeof v !== 'string' || !v.trim())) throw new ValidationError(`${k} must be a name or id`);
  const from = iso(since, 'since');
  const { data, list, tasks } = performance.load(store, { open: true });
  const now = new Date(store.now()).toISOString();
  const cut = data.log.length && data.log[0].seq > 1 ? data.log[0].at : null;

  if (task !== undefined) {
    const t = tasks.get(task);
    if (!t) throw new NotFoundError(`task ${task} not found`);
    const events = data.log.filter((e) => e.ref === task && (!agent || e.actor === agent) && (from === undefined || Date.parse(e.at) >= from));
    const steps = events.slice(-take).map((e) => ({ at: e.at, who: e.actor, what: WORDS[e.action] || e.action.replace(/^task\./, '').replace(/[._]/g, ' '), detail: detailOf(e) }));
    return { task: { id: t.id, title: t.title, status: t.status, assignee: t.assignee, branch: t.worktree?.branch || null, submittedSha: t.submittedSha || null, reviewedBy: t.reviewedBy || null, usage: t.usage || null },
      steps, total: events.length, workers: [...new Set(list.filter((a) => a.task === task).map((a) => a.agent))],
      receipts: (t.receipts || []).slice(-5).map((r) => ({ status: r.status, sha: r.sha, at: r.finishedAt || r.startedAt })),
      missingBefore: cut && (!events.length || events[0].action !== 'task.created') ? cut : null };
  }
  const spans = list.filter((a) => (!agent || a.agent === agent) && (from === undefined || Date.parse(a.to || now) >= from))
    .map((a) => ({ task: a.task, title: clip(tasks.get(a.task)?.title || '(removed task)', 120), agent: a.agent, from: a.from, to: a.to || null, how: a.to ? (a.result || a.how) : 'busy' }))
    .sort((a, b) => a.from.localeCompare(b.from));
  return { now, spans: spans.slice(-take), total: spans.length, agents: [...new Set(spans.slice(-take).map((x) => x.agent))], missingBefore: cut };
}

module.exports = { timeline, LIMITS };
