import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODES, MODE_LIST, businessModelForTemplate, businessModelLabel, preCallHelper } from '../shared/modes';
import { PUBLIC_SITE_MODE } from '../shared/site';

test('pre-call headline is the business model, and the camera prompt stays the smaller helper', () => {
  assert.equal(businessModelLabel('hvac'), 'Heating & Cooling');
  assert.equal(businessModelLabel('plumbing'), 'Plumbing');
  assert.equal(businessModelLabel('auto-body'), 'Auto Body & Collision');
  assert.equal(businessModelLabel('electrical'), 'Electrical');
  assert.equal(businessModelLabel('roofing'), 'Roofing');
  assert.equal(businessModelLabel('appliance-repair'), 'Appliance Repair');

  assert.equal(preCallHelper('hvac'), 'A few questions about what is wrong, then a live video call.');
  assert.equal(preCallHelper('auto-body'), 'Show us the damage.');
  assert.equal(preCallHelper('plumbing'), 'Show us the leak.');
  assert.equal(preCallHelper('roofing'), 'Stay on the ground.');
  assert.match(preCallHelper('electrical'), /Leave the panel closed/);
  assert.match(preCallHelper('appliance-repair'), /sticker/i);

  assert.equal(businessModelForTemplate('general-contracting'), 'General Contracting');
  assert.equal(businessModelForTemplate('hvac'), 'Heating & Cooling');
  assert.equal(businessModelForTemplate('garage-door'), 'Garage Door');

  for (const mode of MODE_LIST) {
    assert.notEqual(mode.businessModel, mode.headline);
    assert.equal(businessModelLabel(mode.id), mode.businessModel);
    assert.notEqual(preCallHelper(mode.id), mode.businessModel);
  }

  assert.equal(MODES.hvac.headline, 'Show the system.');
  assert.equal(MODES.plumbing.headline, 'Show the leak.');
  assert.equal(MODES['auto-body'].headline, 'Walk the damage.');
});

test('the public site is heating and cooling only', () => {
  assert.equal(PUBLIC_SITE_MODE, 'hvac');
  assert.equal(MODES.hvac.label, 'Heating & Cooling');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const call = readFileSync(new URL('../src/pages/CallPage.tsx', import.meta.url), 'utf8');
  const desk = readFileSync(new URL('../src/pages/DashboardPage.tsx', import.meta.url), 'utf8');
  assert.match(app, /path="\/" element=\{<CallPage/);
  assert.doesNotMatch(app, /HomePage/);
  assert.doesNotMatch(call, /All modes/);
  assert.doesNotMatch(call, /Plumbing|Roofing|Auto Body/);
  assert.doesNotMatch(desk, /auto-body/);
  assert.doesNotMatch(desk, /Auto Body/);
});
