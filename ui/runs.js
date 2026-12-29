'use strict';
// The dashboard side of agents AgentHaven starts itself (src/runner.js) and of
// the diff review (src/diff.js). Loaded after app.js and uses its helpers.

const RUN_TEXT = { starting: 'starting', running: 'working', waiting: 'waiting', done: 'done', failed: 'gave up', stopped: 'stopped', lost: 'cut off' };
const RUN_TONE = { starting: 'info', running: 'info', waiting: 'warn', done: 'ok', failed: 'bad', lost: 'bad', stopped: '' };
const isLive = (r) => ['starting', 'running'].includes(r?.status);
const isOpen = (r) => isLive(r) || r?.status === 'waiting';
const runTag = (r) => el('span', { className: `tag ${RUN_TONE[r.status] || ''}`, textContent: RUN_TEXT[r.status] || r.status });

let openRuns = []; // of the whole board, for the cards and the sidebar
let shownRun = null; // the run on screen in the task dialog
let shownNext = 0;
let runTimer = null;
let remarks = []; // remarks on lines, not sent yet: { file, line, text }

// ---- sidebar and cards ----------------------------------------------------------

async function loadRuns() {
  try { openRuns = (await api('/api/runs?open=true&limit=50')).runs; } catch { openRuns = []; }
  $('#runs').hidden = !openRuns.length;
  $('#runs').replaceChildren(...openRuns.map((r) => el('li', {}, el('span', { className: 'row' },
    el('a', { href: '#', className: 'grow', textContent: r.title || r.task, onclick: (e) => { e.preventDefault(); openTask(r.task, 'agent'); } }), runTag(r)),
  el('span', { className: 'm', textContent: `${r.role === 'review' ? 'Reviewed by ' : ''}${r.name}${r.why ? ` · ${r.why}` : ''}` }))));
}
function runCardTag(task) {
  const r = openRuns.find((x) => x.task === task.id);
  return r ? el('span', { className: `tag ${RUN_TONE[r.status]}`, title: `${r.name}, started by AgentHaven`, textContent: `▶ ${r.role === 'review' ? 'reviewing' : RUN_TEXT[r.status]}` }) : null;
}

// ---- the agent tab ------------------------------------------------------------------

function closeRun() { clearTimeout(runTimer); shownRun = null; shownNext = 0; }
const agentMessage = (text) => { $('#agent-msg').textContent = text; };

async function drawAgentTab(runId) {
  closeRun();
  const task = editing;
  if (!task?.id) return;
  let cfg; let list;
  try { [cfg, list] = await Promise.all([api('/api/runner'), api(`/api/runs?task=${task.id}&limit=20`)]); } catch (err) { agentMessage(err.message); return; }
  if (editing?.id !== task.id) return; // another task was opened meanwhile
  const usable = cfg.agents.filter((a) => a.found);
  const busy = list.runs.find((r) => isOpen(r) && r.role === 'work');
  const reviewing = task.status === 'review';
  const canStart = usable.length && cfg.ready && !busy && ['todo', 'review'].includes(task.status);
  $('#agent-start').hidden = !canStart;
  $('#agent-choice').replaceChildren(el('option', { value: '', textContent: 'Best fit' }), ...usable.map((a) => el('option', { value: a.name, textContent: a.name === a.label ? a.name : `${a.name} (${a.label})` })));
  $('#agent-extra').hidden = reviewing;
  $('#agent-go').textContent = reviewing ? 'Let an agent review this' : 'Start agent';
  agentMessage(canStart || busy ? ''
    : !cfg.agents.length ? 'AgentHaven can start an agent on this task by itself, in its own worktree. Choose first which agents it may start.'
      : !usable.length ? 'None of the agents you chose is installed on this computer.'
        : !cfg.ready ? 'Set the repository first, under Code & checks: every agent works in a worktree of its own.'
          : task.status === 'doing' ? `${task.assignee} works on this task.` : '');
  $('#agent-setup').hidden = usable.length > 0;
  $('#agent-runs').replaceChildren(...list.runs.map((r) => {
    const pill = el('button', { type: 'button', className: 'ghost inline-btn', title: `${r.why || ''}`, onclick: () => showRun(r.id) }, `${r.role === 'review' ? 'Review by ' : ''}${r.name} · ${ago(r.startedAt)} `, runTag(r));
    pill.dataset.run = r.id;
    return pill;
  }));
  const first = runId || busy?.id || list.runs[0]?.id;
  $('#run-box').hidden = !first;
  if (first) await showRun(first);
}

function drawRun(r) {
  shownRun = r;
  const used = [r.usage?.tokens ? `${tokens(r.usage.tokens)} tokens` : null, r.usage?.costUsd ? money(r.usage.costUsd) : null, r.rounds ? `${r.rounds} correction round${r.rounds === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
  $('#run-head').replaceChildren(...[el('strong', { textContent: r.name }), runTag(r), used ? el('span', { className: 'm', textContent: used }) : null, r.why ? el('span', { className: 'm', textContent: r.why }) : null].filter(Boolean));
  $(`#agent-runs [data-run="${r.id}"] .tag`)?.replaceWith(runTag(r));
  $('#run-stop').hidden = !isOpen(r);
  // A run that stopped or gave up can go on while its task is free.
  const free = editing && !['review', 'done'].includes(editing.status);
  $('#run-tell-row').hidden = r.role !== 'work' || !(isOpen(r) || free);
  $('#run-tell').placeholder = isLive(r) ? 'Tell the agent something; it reads it after this turn' : 'Say what to do and the agent goes on';
}
// The run changed the task under the open dialog: follow it, and keep what the person typed.
function taskMoved(fresh) {
  const f = $('#task-form');
  editing = { ...editing, status: fresh.status, version: fresh.version, assignee: fresh.assignee, criteria: fresh.criteria };
  f.status.value = fresh.status;
  f.assignee.value = fresh.assignee || '';
  draftCriteria = [...fresh.criteria.map((c) => ({ ...c })), ...draftCriteria.filter((c) => !c.id)];
  renderCriteria();
  $('#tab-criteria-n').textContent = draftCriteria.length ? `${draftCriteria.filter((c) => c.done).length}/${draftCriteria.length}` : '';
  $('#dlg-approve').hidden = $('#dlg-reject').hidden = fresh.status !== 'review';
}
async function showRun(id) {
  closeRun();
  $('#run-log').replaceChildren();
  await readRun(id, true);
}
async function readRun(id, first) {
  let d;
  try { d = await api(`/api/runs/${id}${first ? '?limit=300' : `?after=${shownNext}&limit=500`}`); } catch (err) { agentMessage(err.message); return; }
  if (!$('#task-dialog').open || editing?.id !== d.run.task || (!first && shownRun?.id !== id)) return;
  const log = $('#run-log');
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(...d.output.map((l) => el('div', { className: `l-${l.type}`, textContent: l.text })));
  while (log.childElementCount > 2000) log.firstElementChild.remove();
  if (first || atEnd) log.scrollTop = log.scrollHeight;
  shownNext = d.next;
  const was = shownRun?.status;
  drawRun(d.run);
  if (!first && was !== d.run.status) { // the task moved with it: its status, criteria and version
    try { const fresh = await api(`/api/tasks/${d.run.task}`); if (editing?.id === fresh.id) taskMoved(fresh); } catch { /* deleted */ }
    drawRun(d.run);
  }
  if (isOpen(d.run) || d.next < d.lines) runTimer = setTimeout(() => readRun(id, false), d.next < d.lines ? 50 : isLive(d.run) ? 1000 : 4000);
}
async function runCall(button, fn) {
  button.disabled = true;
  agentMessage('');
  try { const r = await fn(); editing = await api(`/api/tasks/${editing.id}`); fillDialog(editing); await drawAgentTab(r.id); } catch (err) { agentMessage(err.message); } finally { button.disabled = false; }
}
$('#agent-go').addEventListener('click', (e) => runCall(e.target, async () => {
  const review = editing.status === 'review';
  const r = await api('/api/runs', { method: 'POST', body: { task: editing.id, agent: $('#agent-choice').value || undefined, ...(review ? { review: true } : { prompt: $('#agent-prompt').value.trim() || undefined }) } });
  $('#agent-prompt').value = '';
  return r;
}));
$('#run-stop').addEventListener('click', (e) => runCall(e.target, () => api(`/api/runs/${shownRun.id}/stop`, { method: 'POST', body: {} })));
const tellRun = () => {
  const text = $('#run-tell').value.trim();
  if (text && shownRun) runCall($('#run-send'), async () => { const r = await api(`/api/runs/${shownRun.id}/tell`, { method: 'POST', body: { text } }); $('#run-tell').value = ''; return r; });
};
$('#run-send').addEventListener('click', tellRun);
$('#run-tell').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tellRun(); } });

// ---- the changes tab ------------------------------------------------------------------

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
function remarkRow(file, line) {
  const mine = () => remarks.find((r) => r.file === file && r.line === line);
  const input = el('textarea', { rows: 2, value: mine()?.text || '', placeholder: 'What is wrong here, and what should change?' });
  input.setAttribute('aria-label', `Remark on ${file} line ${line}`);
  const row = el('tr', { className: 'remark' }, el('td', { colSpan: 3 }, el('div', { className: 'row' }, input,
    el('button', { type: 'button', className: 'ghost inline-btn', textContent: 'Remove', onclick: () => { remarks = remarks.filter((r) => r !== mine()); row.remove(); drawRemarks(); } }))));
  input.addEventListener('input', () => {
    remarks = remarks.filter((r) => !(r.file === file && r.line === line));
    if (input.value.trim()) remarks.push({ file, line, text: input.value.trim().slice(0, 1000) });
    drawRemarks();
  });
  return row;
}
function patchTable(f, canRemark) {
  const body = el('tbody');
  let was = 0; let now = 0;
  for (const text of f.patch.replace(/\n$/, '').split('\n')) {
    const hunk = text.match(HUNK);
    if (hunk) { was = Number(hunk[1]); now = Number(hunk[2]); body.append(el('tr', { className: 'hunk' }, el('td', { colSpan: 3, textContent: text }))); continue; }
    if (text.startsWith('\\')) continue;
    const kind = text[0] === '+' ? 'add' : text[0] === '-' ? 'del' : 'same';
    const line = kind === 'del' ? null : now;
    const num = el('td', { className: 'num' });
    const row = el('tr', { className: kind }, el('td', { className: 'num', textContent: kind === 'add' ? '' : was }), num, el('td', { className: 'code', textContent: text }));
    if (line && canRemark) {
      const open = () => { if (!row.nextElementSibling?.classList.contains('remark')) row.after(remarkRow(f.file, line)); row.nextElementSibling.querySelector('textarea').focus(); };
      num.append(el('button', { type: 'button', className: 'lineno', textContent: line, title: 'Remark on this line', onclick: open }));
    } else num.textContent = line || '';
    body.append(row);
    if (line && canRemark && remarks.some((r) => r.file === f.file && r.line === line)) body.append(remarkRow(f.file, line));
    if (kind !== 'add') was += 1;
    if (kind !== 'del') now += 1;
  }
  return el('table', { className: 'patch' }, body);
}
function fileBox(task, f, canRemark, open) {
  const box = el('details', { className: 'file', open }, el('summary', {}, el('code', { textContent: f.from ? `${f.from} → ${f.file}` : f.file }), ' ', el('span', { className: 'm', textContent: f.status }), ' ',
    f.binary ? el('span', { className: 'm', textContent: 'binary' }) : el('span', {}, el('span', { className: 'plus', textContent: `+${f.added || 0}` }), ' ', el('span', { className: 'minus', textContent: `−${f.removed || 0}` }))));
  if (f.patch) box.append(patchTable(f, canRemark));
  if (f.left) {
    const more = el('button', { type: 'button', className: 'ghost inline-btn', textContent: 'Show this file', onclick: async () => {
      try {
        const [whole] = (await api(`/api/tasks/${task.id}/diff?file=${encodeURIComponent(f.file)}`)).files;
        box.querySelector('table')?.remove(); more.replaceWith(whole.patch ? patchTable(whole, canRemark) : whole.left || 'Nothing to show.', whole.patch && whole.left ? whole.left : '');
      } catch (err) { showError(err); }
    } });
    box.append(/by name/.test(f.left) ? more : el('p', { className: 'm', textContent: f.left }));
  }
  return box;
}
async function drawChanges() {
  const task = editing;
  if (!task?.id) return;
  $('#diff-files').replaceChildren(el('p', { className: 'm', textContent: 'Reading the changes…' }));
  let d; let runs;
  try { [d, runs] = await Promise.all([api(`/api/tasks/${task.id}/diff`), api(`/api/runs?task=${task.id}&open=true`)]); } catch (err) { $('#diff-head').textContent = err.message; $('#diff-files').replaceChildren(); return; }
  if (editing?.id !== task.id) return;
  diffRun = runs.runs.find((r) => r.role === 'work') || null;
  const canRemark = task.status === 'review' || Boolean(diffRun);
  $('#diff-head').textContent = d.note || (d.total ? `${d.total} file${d.total === 1 ? '' : 's'}, +${d.added} −${d.removed} compared with ${d.base}${d.commit ? `, as submitted in ${d.commit.slice(0, 10)}` : ', as it is now'}.${canRemark ? ' Click a line number to say something about that line.' : ''}` : 'No files changed.');
  $('#diff-files').replaceChildren(...d.files.map((f) => fileBox(task, f, canRemark, d.files.length <= 12)));
  drawRemarks();
}
let diffRun = null; // an agent at work on this task, that can be told the remarks at once
function drawRemarks() {
  const n = remarks.length;
  $('#diff-send-row').hidden = !n;
  $('#diff-send').textContent = `${editing?.status === 'review' ? 'Send back with' : `Tell ${diffRun?.name || 'the agent'}`} ${n} remark${n === 1 ? '' : 's'}`;
  $('#tab-changes-n').textContent = n ? `✎${n}` : '';
}
$('#diff-send').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    if (editing.status === 'review') await api(`/api/tasks/${editing.id}/review`, { method: 'POST', body: { approve: false, remarks } });
    else await api(`/api/runs/${diffRun.id}/tell`, { method: 'POST', body: { text: remarks.map((r) => `- ${r.file}:${r.line}: ${r.text}`).join('\n') } });
    remarks = [];
    $('#task-dialog').close();
    refresh(true);
  } catch (err) { $('#diff-head').textContent = err.message; } finally { e.target.disabled = false; }
});

function tabOpened(name) {
  closeRun();
  if (name === 'agent') drawAgentTab();
  if (name === 'changes') drawChanges();
}
$('#task-dialog').addEventListener('close', () => { closeRun(); remarks = []; $('#agent-prompt').value = ''; $('#run-tell').value = ''; drawRemarks(); });

// ---- which agents AgentHaven may start ----------------------------------------------------

const MODE_TEXT = { edit: 'edit files', full: 'edit and run anything' };
async function saveRunner(changes, text = 'Saved.') {
  try { drawRunner(await api('/api/runner', { method: 'PATCH', body: changes })); $('#runner-msg').textContent = text; } catch (err) { $('#runner-msg').textContent = err.message; loadRunner(); }
}
// The fields of one agent, for sending it back with a change.
const agentFields = (a) => ({ kind: a.kind, ...(a.command ? { command: a.command } : {}), model: a.model || '', mode: a.mode, skills: a.skills || [], ...(a.parallel ? { parallel: a.parallel } : {}) });
function drawRunner(r) {
  const save = (a, change, text) => saveRunner({ agents: { [a.name]: { ...agentFields(a), ...change } } }, text);
  const field = (label, node) => el('label', {}, label, node);
  $('#runner-agents').replaceChildren(...(r.agents.length ? r.agents.map((a) => el('li', {},
    el('div', { className: 'row' }, el('strong', { textContent: a.name }), el('span', { className: 'm grow', textContent: a.command || `${a.label}, ${a.vendor}` }),
      a.found ? el('span', { className: 'tag ok', textContent: 'installed' }) : el('span', { className: 'tag bad', textContent: 'not found' }),
      el('button', { type: 'button', className: 'ghost inline-btn', textContent: 'Remove', onclick: () => saveRunner({ agents: { [a.name]: null } }, `AgentHaven no longer starts ${a.name}.`) })),
    el('div', { className: 'row fields' },
      field('Model', el('input', { value: a.model || '', placeholder: 'its own default', onchange: (e) => save(a, { model: e.target.value.trim() }) })),
      field('May do', el('select', { onchange: (e) => save(a, { mode: e.target.value }) }, Object.entries(MODE_TEXT).map(([v, t]) => el('option', { value: v, textContent: t, selected: v === a.mode })))),
      field('Skills', el('input', { value: (a.skills || []).join(', '), placeholder: 'any task', onchange: (e) => save(a, { skills: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }) })),
      field('At once', el('input', { type: 'number', min: 1, max: 16, value: a.parallel || '', placeholder: 'no limit', className: 'hours', onchange: (e) => save(a, { parallel: e.target.value ? Number(e.target.value) : null }) })))))
    : [el('li', { className: 'empty', textContent: 'None yet. Allow one below.' })]));
  $('#runner-installed').replaceChildren(...r.installed.map((k) => el('button', { type: 'button', className: 'ghost', title: k.vendor, textContent: `+ ${k.label}`, onclick: () => saveRunner({ agents: { [k.kind]: { kind: k.kind } } }, `AgentHaven may start ${k.label} now.`) })));
  $('#runner-installed-h').hidden = !r.installed.length;
  $('#runner-none').textContent = `${r.installed.length || r.agents.length ? 'Also works with' : 'No agent program was found on this computer. AgentHaven works with'} ${r.supported.join(', ')}, and with any other program through a command of your own.`;
  for (const name of ['max', 'rounds', 'minutes']) if (document.activeElement !== $(`#runner-${name}`)) $(`#runner-${name}`).value = r[name];
  $('#runner-auto').checked = r.auto;
  $('#runner-start').value = r.start;
  $('#runner-reviewer').replaceChildren(el('option', { value: '', textContent: 'nobody by itself' }), el('option', { value: 'auto', textContent: 'another agent than the author' }), ...r.agents.map((a) => el('option', { value: a.name, textContent: a.name })));
  $('#runner-reviewer').value = r.reviewer || '';
}
const loadRunner = () => api('/api/runner').then(drawRunner, showError);
const openRunner = () => { $('#runner-msg').textContent = ''; loadRunner().then(() => $('#runner-dialog').showModal()); };
$('#runner-open').addEventListener('click', openRunner);
$('#agent-setup').addEventListener('click', openRunner);
$('#runner-dialog').addEventListener('close', () => { if ($('#task-dialog').open) drawAgentTab(); else refresh(); });
for (const name of ['max', 'rounds', 'minutes']) $(`#runner-${name}`).addEventListener('change', (e) => saveRunner({ [name]: Number(e.target.value) }));
$('#runner-auto').addEventListener('change', (e) => saveRunner({ auto: e.target.checked }, e.target.checked ? 'Ready tasks start by themselves now.' : 'Tasks start only when somebody starts them.'));
$('#runner-start').addEventListener('change', (e) => saveRunner({ start: e.target.value }));
$('#runner-reviewer').addEventListener('change', (e) => saveRunner({ reviewer: e.target.value || null }));
$('#runner-add').addEventListener('click', () => {
  const name = $('#runner-name').value.trim();
  const command = $('#runner-command').value.trim();
  if (!name || !command) { $('#runner-msg').textContent = 'Give a name and a command.'; return; }
  saveRunner({ agents: { [name]: { command } } }, `AgentHaven may start ${name} now.`).then(() => { if (/may start/.test($('#runner-msg').textContent)) { $('#runner-name').value = ''; $('#runner-command').value = ''; } });
});
