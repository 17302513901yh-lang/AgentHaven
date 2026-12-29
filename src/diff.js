'use strict';
// What a task changed, as a diff to read and to comment on.
//
// `taskDiff` compares the task's branch with the point where it left its base:
// the submitted commit while the work is in review (what the reviewer vouches
// for), else everything there is now, uncommitted edits and new files included.
// `review` is reviewTask with remarks on lines: they become part of the comment
// as `file:line: text` with the line they are about, so an agent of any vendor
// can act on them without another tool.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ValidationError, normFile } = require('./store');
const gitx = require('./git');

const LIMITS = { files: 200, patch: 60000, file: 200000, remarks: 50, remark: 1000 };

function run(cwd, args) {
  const r = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || (r.status !== 0 && !(args.includes('--no-index') && r.status === 1))) throw new ValidationError(`git diff failed: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}`);
  return r.stdout;
}
const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv'];
const STATUS = { A: 'added', D: 'deleted', M: 'changed', R: 'renamed', C: 'copied', T: 'type changed' };

// Where the work is and between which commits it lies.
function placeOf(store, id) {
  const task = store.getTask(id);
  const repo = store.getSettings().repo;
  if (!repo?.path) throw new ValidationError('no repository set; a human sets it in the dashboard (Code) or with "agenthaven repo <path>"');
  const base = task.worktree?.base || repo.base;
  const here = task.worktree?.path && fs.existsSync(task.worktree.path);
  // Only a task with a worktree or a submitted commit has changes that are known to be its own.
  if (!task.worktree && !task.submittedSha) return { task, base, none: 'This task has no worktree and nothing was submitted, so AgentHaven does not know which changes are its own.' };
  const cwd = here ? task.worktree.path : repo.path;
  const fixed = task.submittedSha && ['review', 'done'].includes(task.status) ? task.submittedSha : null;
  const to = fixed || (here ? null : task.worktree?.branch || 'HEAD');
  const from = gitx.git(cwd, ['merge-base', base, to || 'HEAD'], { allowFail: true });
  if (!from) return { task, base, none: `The work of this task is no longer in the repository${task.worktree ? ` (branch ${task.worktree.branch})` : ''}.` };
  return { task, base, cwd, from, to };
}

// Lines in a file git does not know yet; nothing for one that is large or not a file.
function linesIn(full) {
  let fd;
  try {
    fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)); // no link, and no waiting on a pipe
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > LIMITS.file) return 0;
    const text = fs.readFileSync(fd, 'utf8');
    return text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
  } catch { return 0; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function taskDiff(store, id, { file, stat = false } = {}) {
  const at = placeOf(store, id);
  const out = { task: at.task.id, title: at.task.title, status: at.task.status, base: at.base, branch: at.task.worktree?.branch || null, commit: at.to && /^[0-9a-f]{40,64}$/.test(at.to) ? at.to : null };
  if (at.none) return { ...out, files: [], total: 0, note: at.none };
  const range = [at.from, ...(at.to ? [at.to] : [])];
  const names = run(at.cwd, ['diff', ...PLAIN, '--name-status', '-M', '-z', ...range]).split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < names.length;) {
    const s = names[i][0];
    const moved = s === 'R' || s === 'C';
    files.push({ file: names[i + (moved ? 2 : 1)], status: STATUS[s] || 'changed', ...(moved ? { from: names[i + 1] } : {}) });
    i += moved ? 3 : 2;
  }
  const counts = new Map();
  const numbers = run(at.cwd, ['diff', ...PLAIN, '--numstat', '-M', '-z', ...range]).split('\0');
  for (let i = 0; i < numbers.length; i++) {
    const [add, del, name] = numbers[i].split('\t');
    if (del === undefined) continue;
    counts.set(name || numbers[i += 2], { added: Number(add) || 0, removed: Number(del) || 0, ...(add === '-' ? { binary: true } : {}) }); // a rename puts its two names in the next parts
  }
  if (!at.to) {
    for (const name of gitx.git(at.cwd, ['ls-files', '--others', '--exclude-standard', '-z'], { raw: true }).split('\0').filter(Boolean)) files.push({ file: name, status: 'added', untracked: true, added: linesIn(path.join(at.cwd, name)), removed: 0 });
  }
  for (const f of files) Object.assign(f, counts.get(f.file) || {});
  const wanted = file === undefined || file === null || file === '' ? null : normFile(String(file));
  const picked = wanted ? files.filter((f) => normFile(f.file) === wanted) : files;
  if (wanted && !picked.length) throw new ValidationError(`${file} is not among the changed files: ${files.slice(0, 10).map((f) => f.file).join(', ') || '(none)'}`);
  let room = wanted ? LIMITS.file : LIMITS.patch;
  const listed = picked.slice(0, LIMITS.files).map(({ untracked, ...f }) => {
    if (stat || f.binary) return f;
    if (room <= 0) return { ...f, left: 'ask for this file by name' };
    let patch;
    if (untracked) {
      const full = path.join(at.cwd, f.file);
      try { if (!fs.lstatSync(full).isFile() || fs.statSync(full).size > LIMITS.file) return { ...f, left: 'too large to show' }; } catch { return f; }
      patch = run(at.cwd, ['diff', ...PLAIN, '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', f.file]);
    } else patch = run(at.cwd, ['diff', ...PLAIN, '-M', ...range, '--', ...(f.from ? [f.from] : []), f.file]);
    // From the first hunk on: the header repeats what the entry already says.
    const hunk = patch.indexOf('\n@@');
    if (hunk < 0) return f;
    patch = patch.slice(hunk + 1);
    if (patch.length > room) { const cut = patch.lastIndexOf('\n', room); patch = patch.slice(0, Math.max(cut, 0)); f.left = wanted ? 'cut: the file is too large to show whole' : 'cut: ask for this file by name'; }
    room -= patch.length;
    return { ...f, patch };
  });
  return { ...out, files: listed, total: files.length, added: files.reduce((n, f) => n + (f.added || 0), 0), removed: files.reduce((n, f) => n + (f.removed || 0), 0) };
}

// The text of a line of the new version, to show what a remark is about.
function lineText(at, file, line) {
  if (!at.cwd) return null;
  try {
    const text = at.to ? run(at.cwd, ['show', `${at.to}:${file}`]) : fs.readFileSync(path.join(at.cwd, file), 'utf8');
    return text.split('\n')[line - 1]?.trim().slice(0, 160) || null;
  } catch { return null; }
}

function withRemarks(store, id, comment, remarks) {
  if (remarks === undefined || remarks === null) return comment;
  if (!Array.isArray(remarks) || remarks.length > LIMITS.remarks) throw new ValidationError(`remarks must be a list of at most ${LIMITS.remarks} {file, line, text}`);
  if (!remarks.length) return comment;
  const checked = remarks.map((r) => {
    const file = r && typeof r.file === 'string' ? normFile(r.file) : '';
    if (!file || file.startsWith('/') || file.split('/').includes('..')) throw new ValidationError('each remark needs a file inside the repository');
    if (r.line !== undefined && r.line !== null && (!Number.isInteger(r.line) || r.line < 1)) throw new ValidationError('line must be a whole number from 1: the line in the new version of the file');
    if (typeof r.text !== 'string' || !r.text.trim() || r.text.length > LIMITS.remark) throw new ValidationError(`each remark needs a text of at most ${LIMITS.remark} characters`);
    return { file, line: r.line || null, text: r.text.trim() };
  });
  let at = {};
  try { at = placeOf(store, id); } catch { /* no repository: the remarks still say where */ }
  const lines = checked.map((r) => {
    const quote = r.line ? lineText(at, r.file, r.line) : null;
    return `- ${r.file}${r.line ? `:${r.line}` : ''}: ${r.text}${quote ? `\n    | ${quote}` : ''}`;
  });
  return [comment && String(comment).trim(), lines.join('\n')].filter(Boolean).join('\n\n').slice(0, 9000);
}

const review = (store, id, { actor, approve, comment, remarks }) => store.reviewTask(id, { actor, approve, comment: withRemarks(store, id, comment, remarks) });

module.exports = { taskDiff, review, LIMITS };
