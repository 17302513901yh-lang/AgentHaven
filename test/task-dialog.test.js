'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the dashboard's real handlers with just the controls the task dialog uses.
function dashboard() {
  const controls = new Map();
  const element = () => Object.assign(new EventTarget(), {
    value: '', open: false, append() {}, after() {}, replaceChildren() {},
    click() { this.dispatchEvent(new Event('click')); },
    showModal() { this.open = true; },
    close() { this.open = false; this.dispatchEvent(new Event('close')); },
    escape() { if (this.dispatchEvent(new Event('cancel', { cancelable: true }))) this.close(); },
  });
  const $ = (selector) => {
    if (!controls.has(selector)) controls.set(selector, element());
    return controls.get(selector);
  };
  const form = $('#task-form');
  for (const name of ['title', 'description', 'priority', 'status', 'assignee', 'skills', 'files', 'review', 'budgetCost', 'budgetTokens']) form[name] = element();
  const document = Object.assign(new EventTarget(), { querySelector: $, querySelectorAll: () => [], createElement: element });
  const context = vm.createContext({ document, window: {}, setInterval() {}, clearTimeout });
  for (const file of ['app.js', 'runs.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../ui', file), 'utf8'), context, { filename: file });
  }
  const dialog = $('#task-dialog');
  function open() {
    context.fillDialog({ id: 't1', title: 'Task', description: 'Original', priority: 1, skills: ['js'], criteria: [{ text: 'Check' }] });
    dialog.showModal();
  }
  open();
  return { $, form, dialog, discard: $('#discard-dialog'), open, context };
}

test('task dialog: unchanged or reverted edits close immediately', () => {
  const { $, form, dialog, discard, open } = dashboard();
  $('#dlg-x').click();
  assert.equal(dialog.open, false);
  open();
  form.description.value = 'Draft';
  form.description.value = 'Original';
  dialog.escape();
  assert.equal(dialog.open, false);
  assert.equal(discard.open, false);
});

test('task dialog: Escape and Cancel keep edits until the user discards them', () => {
  const { $, form, dialog, discard } = dashboard();
  form.description.value = 'Draft';
  dialog.escape();
  assert.ok(dialog.open && discard.open);
  discard.escape();
  assert.ok(dialog.open && !discard.open);
  assert.equal(form.description.value, 'Draft');
  $('#dlg-cancel').click();
  assert.ok(discard.open);
  $('#discard-task').click();
  assert.ok(!dialog.open && !discard.open);
});

test('task dialog: an unsent comment alone prompts and is cleared on discard', () => {
  const { $, dialog, discard, open } = dashboard();
  $('#comment-new').value = 'A question';
  $('#dlg-x').click();
  assert.ok(dialog.open && discard.open);
  assert.equal($('#comment-new').value, 'A question');
  $('#discard-task').click();
  open();
  assert.equal($('#comment-new').value, '');
  $('#dlg-cancel').click();
  assert.ok(!dialog.open && !discard.open);
});

test('task dialog: an unsent line remark alone prompts even on another tab', () => {
  const { dialog, discard, context } = dashboard();
  vm.runInContext("remarks.push({ file: 'a.js', line: 2, text: 'Check this' })", context);
  dialog.escape();
  assert.ok(dialog.open && discard.open);
  discard.escape();
  assert.equal(vm.runInContext('remarks[0].text', context), 'Check this');
});

test('task dialog: status and assignee are saved separately from the form body', () => {
  for (const field of ['status', 'assignee']) {
    const { $, form, discard } = dashboard();
    form[field].value = field === 'status' ? 'blocked' : 'reviewer';
    $('#dlg-cancel').click();
    assert.ok(discard.open, field);
  }
});
