'use strict';
// Finds tasks that look like the same work, before two agents do it twice.
//
// No model and no network: two titles are compared word by word, and a word
// counts more the fewer tasks use it. On a board with forty "Improve X with the
// new rules" tasks the shared words weigh little and X decides. Files that both
// tasks name but that do not overlap, or different numbers and model names in the
// titles ("UH-1Y" and "UH-1H", "#12" and "#13"), say that it is different work.
//
// The score is a hint for whoever reads it, never a verdict: nothing is merged,
// closed or deleted here. Only `create_task {unique: true}` refuses, on request.
const { ConflictError, ValidationError, NotFoundError, ACTIVE, overlaps, normFile } = require('./store');

const LIMITS = { min: 0.6, similar: 5, page: 20, max: 100, common: 60, cache: 20000 };
const STOP = new Set(('a an and are as at be by for from in into is it of on or so that the this to with '
  + 'aan bij dat de die dit een en het in is met naar of om op te uit van voor').split(' '));
const WORD = /[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const DIGIT = /\p{N}/u;

// "limits", "limited" and "limiting" are one word here. Rough on purpose: both
// sides go through the same function, so a stem need not be a real word.
function stem(word) {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  let w = word.endsWith('ss') ? word : word.replace(/s$/, '');
  if (w.length > 5) w = w.replace(/(?:ing|ed)$/, '');
  if (w.length > 3) w = w.replace(/e$/, '');
  return w.replace(/([b-df-hj-np-tv-z])\1$/, '$1');
}

function words(text) {
  const out = new Set();
  for (const raw of String(text || '').normalize('NFKC').toLowerCase().match(WORD) || []) {
    if (CJK.test(raw)) { // no spaces between words: compare pairs of characters
      const chars = [...raw];
      if (chars.length === 1) out.add(raw);
      for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1]);
      continue;
    }
    // A name with a number in it ("uh-1y", "0.10.3") is one word; "sign-in" is two.
    for (const part of DIGIT.test(raw) ? [raw] : raw.split(/[-.]/)) if (!STOP.has(part)) out.add(stem(part));
  }
  return out;
}

// Titles are read again on every call; a server or MCP session keeps their words.
const seen = new Map();
function titleWords(title) {
  let w = seen.get(title);
  if (!w) {
    if (seen.size >= LIMITS.cache) seen.clear();
    seen.set(title, w = words(title));
  }
  return w;
}

function weigher(tasks, extra) {
  const count = new Map();
  const add = (t) => { for (const w of titleWords(t.title)) count.set(w, (count.get(w) || 0) + 1); };
  tasks.forEach(add);
  if (extra) add(extra);
  const n = tasks.length + (extra ? 1 : 0);
  const weight = (w) => Math.log(1 + n / (count.get(w) || 1));
  return { count, weight };
}

function alike(a, b, weight) {
  let both = 0;
  let all = 0;
  for (const w of a) { const v = weight(w); all += v; if (b.has(w)) both += v; }
  for (const w of b) if (!a.has(w)) all += weight(w);
  return all ? both / all : 0;
}

const ownNumbers = (a, b) => [...a].some((w) => DIGIT.test(w) && !b.has(w));

function compare(a, b, weight, min) {
  const wa = titleWords(a.title);
  const wb = titleWords(b.title);
  const title = alike(wa, wb, weight);
  // The description and shared files add at most 0.45, so most pairs stop here.
  if (title * 0.7 + 0.45 < min) return null;
  let score = title;
  if (a.description && b.description) {
    const da = words(a.description);
    const db = words(b.description);
    if (da.size > 3 && db.size > 3) score = title * 0.7 + alike(da, db, weight) * 0.3;
  }
  let file = null;
  if (a.files.length && b.files.length) {
    file = a.files.find((f) => b.files.some((g) => overlaps(f, g))) || null;
    score = file ? score + 0.15 : score * 0.5;
  }
  if (ownNumbers(wa, wb) && ownNumbers(wb, wa)) score *= 0.5;
  score = Math.min(1, Math.round(score * 100) / 100);
  if (score < min) return null;
  const sharedWords = [...wa].filter((w) => wb.has(w)).sort((x, y) => weight(y) - weight(x)).slice(0, 5);
  return { score, sharedWords, sharedFile: file };
}

// Tasks that already say how they belong together are not reported as duplicates.
function related(a, b) {
  return a.id === b.id || a.parent === b.id || b.parent === a.id
    || (a.dependsOn || []).includes(b.id) || (b.dependsOn || []).includes(a.id)
    || (a.links || []).some((l) => l.to === b.id && l.type !== 'relates-to')
    || (b.links || []).some((l) => l.to === a.id && l.type !== 'relates-to');
}

const brief = (t) => ({ id: t.id, title: t.title, status: t.status, assignee: t.assignee });
const byScore = (x, y) => y.score - x.score || (x.status === 'done') - (y.status === 'done');

// Tasks on the board that look like `probe` (a task, or the title, description
// and files of one that does not exist yet), most alike first.
function similar(data, probe, { limit = LIMITS.similar, min = LIMITS.min, only } = {}) {
  const known = data.tasks.some((t) => t.id === probe.id);
  const { weight } = weigher(data.tasks, known ? null : probe);
  const out = [];
  for (const t of data.tasks) {
    if (related(probe, t) || (only && !only(t))) continue;
    const hit = compare(probe, t, weight, min);
    if (hit) out.push({ ...brief(t), ...hit });
  }
  return out.sort(byScore).slice(0, limit);
}

// Every pair on the board with at least one open task. Words that more than
// LIMITS.common tasks use never start a comparison, so a large board stays quick.
function pairs(data, { limit, min }) {
  const { count, weight } = weigher(data.tasks);
  const byWord = new Map();
  const out = [];
  data.tasks.forEach((t, i) => {
    const near = new Set();
    for (const w of titleWords(t.title)) {
      if (count.get(w) > LIMITS.common) continue;
      if (!byWord.has(w)) byWord.set(w, []);
      for (const j of byWord.get(w)) near.add(j);
      byWord.get(w).push(i);
    }
    for (const j of near) {
      const o = data.tasks[j];
      if ((t.status === 'done' && o.status === 'done') || related(t, o)) continue;
      const hit = compare(o, t, weight, min);
      if (hit) out.push({ a: brief(o), b: brief(t), ...hit });
    }
  });
  out.sort((x, y) => y.score - x.score);
  return { pairs: out.slice(0, limit), total: out.length };
}

const HINT = 'Same work? Take or comment on that task, or link the two (link_tasks type "duplicates"). Different work? Say in the title or files what differs.';

function find(store, { id, title, description, files, limit, min } = {}) {
  const take = limit === undefined ? LIMITS.page : limit;
  if (!Number.isInteger(take) || take < 1 || take > LIMITS.max) throw new ValidationError(`limit must be a whole number from 1 to ${LIMITS.max}`);
  const least = min === undefined ? LIMITS.min : min;
  if (typeof least !== 'number' || !(least >= 0.3 && least <= 1)) throw new ValidationError('min must be a number from 0.3 to 1');
  if (id !== undefined && title !== undefined) throw new ValidationError('give an id or a title, not both');
  if (id === undefined && title === undefined && (description !== undefined || files !== undefined)) throw new ValidationError('title is required with description or files');
  const data = store.fresh();
  if (id === undefined && title === undefined) {
    const r = pairs(data, { limit: take, min: least });
    return { ...r, hint: r.total ? HINT : 'No two open tasks look alike.' };
  }
  let probe;
  if (id !== undefined) {
    probe = data.tasks.find((t) => t.id === id);
    if (!probe) throw new NotFoundError(`task ${id} not found`);
  } else {
    if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new ValidationError('title must be 1 to 200 characters');
    if (description !== undefined && (typeof description !== 'string' || description.length > 20000)) throw new ValidationError('description must be text (max 20000 characters)');
    if (files !== undefined && (!Array.isArray(files) || files.length > 100 || files.some((f) => typeof f !== 'string'))) throw new ValidationError('files must be a list of paths');
    probe = { title, description, files: (files || []).map((f) => normFile(f)) };
  }
  const list = similar(data, probe, { limit: take, min: least });
  return { similar: list, hint: list.length ? HINT : 'Nothing on the board looks like this.' };
}

// For `create_task {unique: true}`, inside the lock that adds the task: of two
// agents that add the same work at the same moment, the second one is refused.
function assertUnique(data, task) {
  const [hit] = similar(data, task, { limit: 1, only: (t) => t.status !== 'done' });
  if (hit) throw new ConflictError(`"${hit.title}" (${hit.id}, ${hit.status}${hit.assignee ? `, ${hit.assignee}` : ''}) looks like the same work; take or comment on that task, or add yours without unique`, data.tasks.find((t) => t.id === hit.id));
}

// A new task, with the ones it looks like.
function noted(store, task) {
  const list = similar(store.read(), task);
  return list.length ? { ...task, similar: list, similarHint: HINT } : task;
}

// Who is working right now on something that looks like the task `actor` takes.
function busy(store, task, actor) {
  const list = similar(store.read(), task, { limit: 3, only: (t) => ACTIVE.includes(t.status) && t.assignee && t.assignee !== actor });
  return list.length ? { ...task, similarActive: list, similarHint: 'Another agent is on what may be the same work: ask them (send_message) before you start.' } : task;
}

module.exports = { find, similar, assertUnique, noted, busy, LIMITS };
