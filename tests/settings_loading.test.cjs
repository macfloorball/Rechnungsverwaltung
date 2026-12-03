'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

// Exercise the real form helpers with a DOM that permits sibling insertion,
// as initializeSignatures does while the initial settings request is pending.
const source = fs.readFileSync(require('node:path').join(__dirname, '../frontend/js/settings.js'), 'utf8');
const helpers = source.slice(source.indexOf('  function setFormBusy('), source.indexOf('  function applyOrganizationSettings('));
function fixture() {
  const siblings = [];
  const controls = [{ disabled: false }, { disabled: true }];
  const form = {
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    querySelectorAll() { return controls; },
    before(node) { siblings.splice(siblings.indexOf(this), 0, node); },
    get previousElementSibling() { return siblings[siblings.indexOf(this) - 1]; },
  };
  siblings.push(form);
  const context = vm.createContext({
    formLoadingStatuses: new WeakMap(),
    element: () => ({
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    }),
  });
  vm.runInContext(helpers, context);
  return { ...context, form, controls, siblings };
}

test('initial request hides its original status after signature section insertion', () => {
  const { lockForm, setFormBusy, form, controls, siblings } = fixture();
  const unlock = lockForm(form);
  const status = siblings[0];
  assert.equal(status.hidden, false);
  assert.ok(controls.every(control => control.disabled));
  form.before({ hasAttribute: () => false });
  setFormBusy(form, true);
  unlock();
  assert.equal(status.hidden, true);
  assert.equal(form.attributes['aria-busy'], 'false');
  assert.deepEqual(controls.map(control => control.disabled), [false, true]);
  assert.equal(siblings.length, 3, 'no orphan loading status is created');
  unlock();
  const finishSave = lockForm(form);
  assert.equal(status.hidden, false);
  finishSave();
  assert.equal(status.hidden, true);
  assert.equal(siblings.length, 3);
});

test('failed initial load clears status while controls stay locked for retry', () => {
  const { lockForm, setFormBusy, form, controls, siblings } = fixture();
  const unlock = lockForm(form);
  const status = siblings[0];
  form.before({ hasAttribute: () => false });
  setFormBusy(form, false);
  assert.equal(status.hidden, true);
  assert.ok(controls.every(control => control.disabled));
  setFormBusy(form, true);
  assert.equal(status.hidden, false);
  unlock();
  assert.equal(status.hidden, true);
  assert.equal(siblings.length, 3);
});
