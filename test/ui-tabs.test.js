'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const html = readFileSync('ui/index.html', 'utf8');
const app = readFileSync('ui/app.js', 'utf8');

const tabRe = /<button type="button" role="tab" id="tab-([\w-]+)" data-tab="[\w-]+" aria-selected="(true|false)" aria-controls="panel-([\w-]+)" tabindex="(-?\d)">/g;
const panelRe = /<div class="tab" id="panel-([\w-]+)" role="tabpanel" aria-labelledby="tab-([\w-]+)" data-panel="([\w-]+)"([^>]*)>/g;
const tabs = [...html.matchAll(tabRe)];
const panels = [...html.matchAll(panelRe)];

function makeElement(attrs, dataset) {
  const store = new Map(Object.entries(attrs));
  return {
    dataset,
    attrs: store,
    tabIndex: store.has('tabindex') ? Number(store.get('tabindex')) : 0,
    hidden: /\bhidden\b/.test(store.get('hidden') || ''),
    listeners: {},
    setAttribute(k, v) { store.set(k, String(v)); if (k === 'tabindex') this.tabIndex = Number(v); },
    getAttribute(k) { return store.get(k) ?? null; },
    addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
    focus() { this.focused = true; },
    dispatch(k, event) { for (const fn of this.listeners[k] || []) fn(event); },
  };
}

function harness() {
  const els = tabs.map((m) => makeElement(
    { id: `tab-${m[1]}`, role: 'tab', 'aria-selected': m[2], 'aria-controls': `panel-${m[3]}`, tabindex: m[4] },
    { tab: m[1] },
  ));
  const panelEls = panels.map((m) => makeElement(
    { id: `panel-${m[1]}`, role: 'tabpanel', 'aria-labelledby': `tab-${m[2]}`, ...(m[4].includes('hidden') ? { hidden: '' } : {}) },
    { panel: m[3] },
  ));
  const start = app.indexOf('function selectTab(');
  const end = app.indexOf('function sparkline(');
  assert.ok(start > 0 && end > start, 'selectTab / tab listener block exists');
  const code = app.slice(start, end);
  const sandbox = {
    $$: (sel) => (sel === '.tabs [role=tab]' ? els : panelEls),
    tabOpened: () => {},
  };
  vm.runInNewContext(code + '\nthis.selectTab = selectTab;', sandbox);
  return { els, panelEls, selectTab: sandbox.selectTab };
}

test('#412: each tab names its panel and each panel names its tab', () => {
  assert.equal(tabs.length, 7);
  assert.equal(panels.length, 7);
  const tabNames = tabs.map((m) => m[1]);
  assert.deepEqual(panels.map((m) => m[3]), tabNames, 'panel order matches tab order');
  const { els: tabEls, panelEls } = harness();
  const byId = new Map([...tabEls, ...panelEls].map((e) => [e.getAttribute('id'), e]));
  for (const m of tabs) {
    const tab = byId.get(`tab-${m[1]}`);
    const panel = byId.get(`panel-${m[1]}`);
    assert.equal(tab.getAttribute('aria-controls'), `panel-${m[1]}`);
    assert.equal(panel.getAttribute('aria-labelledby'), `tab-${m[1]}`);
    assert.equal(panel.getAttribute('role'), 'tabpanel');
  }
  assert.equal(byId.get('tab-details').getAttribute('aria-selected'), 'true');
  assert.equal(byId.get('tab-details').tabIndex, 0);
  for (const name of tabNames.slice(1)) assert.equal(byId.get(`tab-${name}`).tabIndex, -1, `${name} starts out of the Tab order`);
});

test('#412: ArrowLeft/ArrowRight/Home/End move selection, focus and panel visibility', () => {
  const { els: tabEls, panelEls, selectTab } = harness();
  const press = (i, key) => {
    let prevented = false;
    tabEls[i].dispatch('keydown', { key, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  const active = () => tabEls.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  const visible = () => panelEls.filter((p) => !p.hidden).map((p) => p.dataset.panel);

  tabEls[0].dispatch('click', {});
  assert.equal(active(), 0);
  assert.deepEqual(visible(), ['details']);
  assert.equal(tabEls.filter((b) => b.tabIndex === 0).length, 1);

  assert.equal(press(0, 'ArrowRight'), true);
  assert.equal(active(), 1);
  assert.equal(tabEls[1].focused, true);
  assert.deepEqual(visible(), ['criteria']);
  assert.equal(tabEls[0].tabIndex, -1);
  assert.equal(tabEls[1].tabIndex, 0);

  assert.equal(press(1, 'ArrowLeft'), true);
  assert.equal(active(), 0);
  assert.equal(press(0, 'ArrowLeft'), true);
  assert.equal(active(), 6, 'ArrowLeft wraps from first to last');
  assert.equal(press(6, 'ArrowRight'), true);
  assert.equal(active(), 0, 'ArrowRight wraps from last to first');

  assert.equal(press(3, 'Home'), true);
  assert.equal(active(), 0);
  assert.equal(press(3, 'End'), true);
  assert.equal(active(), 6);
  assert.deepEqual(visible(), ['history']);

  tabEls[2].dispatch('click', {});
  assert.equal(active(), 2, 'clicking still works');
  assert.deepEqual(visible(), ['comments']);
  selectTab('details');
  assert.equal(active(), 0);
});
