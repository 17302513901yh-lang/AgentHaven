'use strict';

// One snapshot per query. Walk backwards from leaves so a deep board never
// consumes the JS call stack. Count tasks, not hours or distinct descendants.
function schedule(tasks, active) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const holders = tasks.filter(t => t.assignee && t.files.length && active.includes(t.status));
  const children = new Map();
  const parents = new Map();
  const remaining = new Map();
  const depth = new Map();
  const next = new Map();
  for (const t of tasks) {
    if (t.status === 'done') continue;
    remaining.set(t.id, 0);
    if (t.parent) {
      if (!children.has(t.parent)) children.set(t.parent, []);
      children.get(t.parent).push(t);
    }
  }
  const dependencies = t => t.dependsOn.map(id => byId.get(id)).filter(d => d && d.status !== 'done');
  const leaves = [];
  for (const id of remaining.keys()) {
    const t = byId.get(id);
    // Split parents also wait for their children. Count each edge only once.
    const needs = new Set([...dependencies(t), ...(children.get(id) || [])]);
    parents.set(id, needs);
    for (const d of needs) remaining.set(d.id, remaining.get(d.id) + 1);
  }
  for (const [id, n] of remaining) if (!n) leaves.push(id);
  let root;
  for (let i = 0; i < leaves.length; i++) {
    const id = leaves[i];
    const length = depth.get(id) || 1;
    depth.set(id, length);
    if (!root || length > depth.get(root)) root = id;
    for (const d of parents.get(id)) {
      if (length + 1 > (depth.get(d.id) || 0)) {
        depth.set(d.id, length + 1);
        next.set(d.id, id);
      }
      remaining.set(d.id, remaining.get(d.id) - 1);
      if (!remaining.get(d.id)) leaves.push(d.id);
    }
  }
  // With a cycle there is no longest path. Preserve the old priority/age
  // ordering and let the existing dependency and split gates decide readiness.
  const unresolved = remaining.size - leaves.length;
  const rank = t => unresolved ? 0 : depth.get(t.id) || 0;
  const order = (a, b) => a.priority - b.priority || rank(b) - rank(a) || Date.parse(a.createdAt) - Date.parse(b.createdAt);
  const path = [];
  if (!unresolved) for (let id = root; id && path.length < 12; id = next.get(id)) path.push(id);
  const summary = { path, length: unresolved ? null : depth.get(root) || 0, unresolved };
  return { children, dependencies, holders, rank, order, summary };
}

module.exports = { schedule };
