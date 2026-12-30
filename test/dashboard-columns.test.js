'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function tasks(count, status = 'done') {
  return Array.from({ length: count }, (_, i) => {
    const id = `${status}-${i + 1}`;
    const time = new Date(i * 1000).toISOString();
    return { id, title: id, status, priority: 1, createdAt: time, updatedAt: time, criteria: [], usage: {}, files: [], skills: [] };
  });
}

// Run the dashboard scripts with a small DOM and no server or Electron.
function dashboard(rows) {
  const controls = new Map();
  const element = (tag) => Object.assign(new EventTarget(), {
    tag, value: '', children: [], classList: { add() {}, remove() {} },
    append(...nodes) {
      for (const node of nodes) {
        if (typeof node === 'object') node.parent = this;
        this.children.push(node);
      }
    },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    querySelector() { return null; }, after() {}, focus() { document.activeElement = this; },
    showModal() { this.open = true; },
    close() { this.open = false; this.dispatchEvent(new Event('close')); },
  });
  const $ = (selector) => {
    if (selector === 'dialog[open]') return $('#task-dialog').open ? $('#task-dialog') : null;
    if (!controls.has(selector)) controls.set(selector, element());
    return controls.get(selector);
  };
  const document = Object.assign(new EventTarget(), { querySelector: $, querySelectorAll: () => [], createElement: element });
  for (const name of ['title', 'description', 'priority', 'status', 'assignee', 'skills', 'files', 'review', 'budgetCost', 'budgetTokens']) {
    $('#task-form')[name] = element();
  }
  const ui = vm.createContext({ document, window: {}, setInterval() {}, clearTimeout });
  for (const file of ['app.js', 'runs.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../ui', file), 'utf8'), ui, { filename: file });
  }
  ui.api = async (url) => {
    if (url === '/api/tasks') return rows;
    if (url.startsWith('/api/tasks/')) return rows.find(t => url === '/api/tasks/' + t.id);
    if (url === '/api/stats') return { counts: {}, usage: {} };
    return [];
  };
  for (const fn of ['renderInbox', 'loadRuns', 'renderDreams', 'renderGuard', 'renderCode']) ui[fn] = () => {};
  const column = (label = 'Done') => $('#board').children.find(c => c.ariaLabel === label);
  const cards = (label) => column(label).children.filter(c => c.draggable);
  const last = (label) => column(label).children.at(-1);
  return { ui, $, column, cards, last };
}

test('dashboard: show the next cards in order and keep the expanded column and open task on refresh', async () => {
  const rows = tasks(120);
  const { ui, $, column, cards, last } = dashboard(rows);
  await ui.refresh();
  assert.equal(column().children[0].children[1].textContent, 120);
  assert.equal(cards().length, 30);
  assert.equal(last().textContent, 'Show 30 more (90 left)');
  last().onclick();
  assert.equal(cards().length, 60);
  assert.equal(last().textContent, 'Show 30 more (60 left)');
  assert.equal(ui.document.activeElement, cards()[30]);
  await cards()[30].onclick();
  $('#task-form').description.value = 'Draft';
  rows.pop();
  await ui.refresh();
  assert.equal(last().textContent, 'Show 30 more (60 left)');
  await ui.refresh(true);
  assert.equal($('#task-dialog').open, true);
  assert.equal($('#dlg-id').textContent, 'done-90');
  assert.equal($('#task-form').description.value, 'Draft');
  $('#task-dialog').close();
  assert.equal(cards().length, 60);
  assert.equal(last().textContent, 'Show 30 more (59 left)');
  last().onclick();
  assert.equal(last().textContent, 'Show 29 more (29 left)');
  last().onclick();
  assert.equal(last(), cards().at(-1));
  assert.deepEqual(cards().map(c => c.children[0].textContent), rows.map(t => t.title).reverse());
});

test('dashboard: other columns can expand independently past 200 cards', async () => {
  const { ui, last, cards } = dashboard([...tasks(31), ...tasks(201, 'todo')]);
  await ui.refresh();
  assert.equal(cards('To do').length, 200);
  assert.equal(last('To do').textContent, 'Show 1 more (1 left)');
  last('To do').onclick();
  await ui.refresh();
  assert.equal(cards('To do').length, 201);
  assert.equal(last('To do').children[0].textContent, 'todo-201');
  assert.equal(cards().length, 30);
});

test('dashboard: 1,000 done tasks only build one page of cards at a time', async () => {
  const { ui, $, last, cards } = dashboard(tasks(1000));
  const card = ui.card;
  let built = 0;
  ui.card = (task) => { built++; return card(task); };
  await ui.refresh();
  assert.equal(built, 30);
  assert.equal(last().textContent, 'Show 30 more (970 left)');
  last().onclick();
  assert.equal(built, 60);
  $('#filter').value = 'done-99';
  $('#filter').dispatchEvent(new Event('input'));
  assert.equal(cards().length, 11);
  assert.equal(last(), cards().at(-1));
  $('#filter').value = '';
  $('#filter').dispatchEvent(new Event('input'));
  assert.equal(cards().length, 30);
});
