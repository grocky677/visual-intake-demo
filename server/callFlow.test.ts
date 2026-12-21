import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PRACTICE_CLOSE,
  furnaceLocation,
  hvacNeedsAtticFlow,
  looksLikeCallComplete,
  mentionsAtticOrUpstairs,
} from '../shared/callFlow';
import { missedShotLabels, requiredShots } from '../shared/crm';
import { INTAKE, cleanIntake, missingIntake } from '../shared/intake';
import { greetingInstructions, kickoffText, realtimeSession, systemInstruction } from '../shared/prompts';
import { TRADE_SLUGS } from '../shared/tradeSite';

const atticIntake = cleanIntake('hvac', {
  problem: 'No heat',
  duration: 'Just started today',
  extras: { systemType: 'Furnace', furnaceLocation: 'Attic' },
});

const basementIntake = cleanIntake('hvac', {
  problem: 'No heat',
  duration: 'Just started today',
  extras: { systemType: 'Furnace', furnaceLocation: 'Basement' },
});

test('only the HVAC intake asks where the furnace is located', () => {
  assert.deepEqual(
    INTAKE.hvac.fields.find((field) => field.id === 'furnaceLocation'),
    { id: 'furnaceLocation', label: 'Where is your furnace located?', kind: 'choice', options: ['Basement', 'Attic'], required: true },
  );
  for (const mode of TRADE_SLUGS) {
    if (mode === 'hvac') continue;
    assert.equal(INTAKE[mode].fields.some((field) => field.id === 'furnaceLocation' || /furnace located/i.test(field.label)), false, mode);
  }
  assert.deepEqual(missingIntake('hvac', { problem: 'No heat', duration: 'A few days', extras: { systemType: 'Furnace' } }), [
    'where is your furnace located?',
  ]);
});

test('furnace location is cleaned into the HVAC call session before the assistant speaks', () => {
  assert.equal(furnaceLocation(atticIntake), 'Attic');
  assert.equal(furnaceLocation(basementIntake), 'Basement');
  const attic = realtimeSession('hvac', 'Northline Service Co.', 'gpt-realtime-2.1', { intake: atticIntake });
  assert.match(attic.instructions, /Furnace location from the pre-call form: Attic/);
  assert.match(attic.instructions, /never ask the homeowner to climb into the attic/i);
  assert.match(attic.instructions, /thermostat on camera if it is available/);
  assert.match(attic.instructions, /roughly how old it is, the brand or type if they know it/);
  assert.doesNotMatch(attic.instructions, /Required shots before goodbye: data plate/);
  assert.equal(attic.tools.some((tool) => tool.name === 'complete_call'), true);
  assert.match(greetingInstructions('hvac', 'Northline', false, atticIntake), /furnace is in the attic/);
  assert.match(greetingInstructions('hvac', 'Northline', false, atticIntake), /never ask them to climb/);
  assert.match(kickoffText('hvac', atticIntake), /Do not ask them to climb into the attic/);

  const basement = realtimeSession('hvac', 'Northline Service Co.', 'gpt-realtime-2.1', { intake: basementIntake });
  assert.match(basement.instructions, /Furnace location from the pre-call form: Basement/);
  assert.match(basement.instructions, /unless the homeowner later says the furnace is upstairs or in the attic/i);
  assert.match(greetingInstructions('hvac', 'Northline', false, basementIntake), /furnace is in the basement/);
  assert.match(greetingInstructions('hvac', 'Northline', false, basementIntake), /thermostat/);
});

test('HVAC attic flow drops unsafe equipment shots and other trades stay unchanged', () => {
  assert.equal(hvacNeedsAtticFlow('hvac', atticIntake), true);
  assert.equal(hvacNeedsAtticFlow('hvac', basementIntake, 'The furnace is upstairs in the attic.'), true);
  assert.equal(hvacNeedsAtticFlow('plumbing', atticIntake, 'The furnace is in the attic.'), false);
  assert.equal(mentionsAtticOrUpstairs('It is upstairs.'), true);
  assert.deepEqual(
    requiredShots('hvac', { intake: atticIntake }).map((shot) => shot.label),
    ['Thermostat or error code'],
  );
  assert.deepEqual(missedShotLabels('hvac', ['Thermostat'], { intake: atticIntake }), []);
  assert.ok(missedShotLabels('hvac', ['Thermostat']).includes('Data plate / model and serial'));
});

test('every trade closing tells the homeowner the call is complete and names the owner review', () => {
  for (const mode of ['hvac', 'plumbing', 'roofing', 'auto-body', 'appliance-repair', 'fence'] as const) {
    const text = systemInstruction(mode, 'Northline Service Co.');
    assert.match(text, /thank the homeowner and confirm you have everything needed/i, mode);
    assert.match(text, /sent straight over to the owner/, mode);
    assert.match(text, /reviewed and approved the quote/, mode);
    assert.match(text, /call is complete/, mode);
    assert.match(text, /complete_call/, mode);
    const session = realtimeSession(mode, 'Northline Service Co.', 'gpt-realtime-2.1');
    assert.equal(session.tools.some((tool) => tool.name === 'complete_call'), true, mode);
  }
  assert.equal(looksLikeCallComplete(PRACTICE_CLOSE), true);
  assert.equal(looksLikeCallComplete('Please show me the thermostat.'), false);
  assert.match(PRACTICE_CLOSE, /owner/);
  assert.match(PRACTICE_CLOSE, /hang up/);
});
