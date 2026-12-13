import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODES, MODE_LIST, businessModelForTemplate, businessModelLabel, preCallHelper } from '../shared/modes';

test('pre-call headline is the business model, and the camera prompt stays the smaller helper', () => {
  assert.equal(businessModelLabel('hvac'), 'Heating & Cooling / Plumbing');
  assert.equal(businessModelLabel('plumbing'), 'Plumbing');
  assert.equal(businessModelLabel('auto-body'), 'Auto Body & Collision');
  assert.equal(businessModelLabel('electrical'), 'Electrical');
  assert.equal(businessModelLabel('roofing'), 'Roofing');
  assert.equal(businessModelLabel('appliance-repair'), 'Appliance Repair');
  assert.equal(businessModelLabel('fence'), 'Fence & Gate Pros');

  assert.equal(preCallHelper('hvac'), 'Show us the system.');
  assert.equal(preCallHelper('auto-body'), 'Show us the damage.');
  assert.equal(preCallHelper('plumbing'), 'Show us the leak.');
  assert.equal(preCallHelper('roofing'), 'Stay on the ground.');
  assert.match(preCallHelper('electrical'), /Leave the panel closed/);
  assert.match(preCallHelper('appliance-repair'), /sticker/i);
  assert.equal(preCallHelper('fence'), 'Point your camera along the fence line.');

  assert.equal(businessModelForTemplate('general-contracting'), 'General Contracting');
  assert.equal(businessModelForTemplate('hvac'), 'Heating & Cooling / Plumbing');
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

test('the combined public landing no longer lists the six trades', () => {
  const source = readFileSync(new URL('../src/pages/HomePage.tsx', import.meta.url), 'utf8');
  assert.match(source, /Archived/);
  assert.doesNotMatch(source, /MODE_LIST/);
  assert.doesNotMatch(source, /mode-grid/);
  assert.doesNotMatch(source, /Heating & Cooling|Plumbing|Roofing|Auto Body|Electrical|Appliance/);
});
