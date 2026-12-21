import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { INTAKE, cleanIntake } from '../shared/intake';
import { AGE_GUIDANCE, realtimeSession, systemInstruction } from '../shared/prompts';
import { MOCK_SCENARIOS, runAllMockCalls } from '../shared/mockCall';

const TRADES = ['hvac', 'roofing', 'plumbing', 'auto-body', 'appliance-repair', 'fence'] as const;
const REMOVED_LABELS = [
  /brand and about how old/i,
  /brand and model if you can see it/i,
  /about how old is the roof/i,
];

test('pre-call forms keep contact fields unlabeled as optional and drop brand and age inputs', () => {
  const form = fs.readFileSync(path.resolve(new URL('..', import.meta.url).pathname, 'src', 'pages', 'CallPage.tsx'), 'utf8');
  assert.match(form, /<span>Your name<\/span>/);
  assert.match(form, /<span>Phone number<\/span>/);
  assert.match(form, /<span>Email \(Gmail\)<\/span>/);
  assert.doesNotMatch(form, /Your name <em>optional<\/em>/);
  assert.doesNotMatch(form, /Phone number <em>optional<\/em>/);
  assert.doesNotMatch(form, /Email \(Gmail\) <em>optional<\/em>/);

  for (const mode of TRADES) {
    for (const field of INTAKE[mode].fields) {
      assert.equal(REMOVED_LABELS.some((pattern) => pattern.test(field.label)), false, mode + ' ' + field.label);
      assert.equal(field.id === 'equipment' || field.id === 'brand' || field.id === 'age', false, mode + ' ' + field.id);
    }
  }

  assert.deepEqual(
    INTAKE.hvac.fields.find((field) => field.id === 'furnaceLocation'),
    { id: 'furnaceLocation', label: 'Where is your furnace located?', kind: 'choice', options: ['Basement', 'Attic'], required: true },
  );
  for (const mode of TRADES) {
    if (mode === 'hvac') continue;
    assert.equal(INTAKE[mode].fields.some((field) => field.id === 'furnaceLocation'), false, mode);
  }

  const cleaned = cleanIntake('hvac', {
    problem: 'No heat',
    duration: 'A few days',
    extras: { systemType: 'Furnace', furnaceLocation: 'Basement', equipment: 'Carrier, 10 years', brand: 'Carrier', age: '10 years' },
  });
  assert.equal(cleaned?.extras.equipment, undefined);
  assert.equal(cleaned?.extras.brand, undefined);
  assert.equal(cleaned?.extras.age, undefined);
  assert.equal(cleaned?.extras.furnaceLocation, 'Basement');
});

test('every trade FaceTime prompt asks age on the call and reassures when the homeowner is unsure', () => {
  for (const mode of TRADES) {
    const text = systemInstruction(mode, 'Northline Service Co.');
    assert.match(text, /naturally ask how old/, mode);
    assert.match(text, /completely okay and move on smoothly/, mode);
    assert.match(text, /Do not press them/, mode);
    assert.match(text, /Never invent a brand, model, serial, year, or age/, mode);
    assert.match(text, /5 to 9 minutes/, mode);
    assert.match(text, /call is complete/, mode);
    const session = realtimeSession(mode, 'Northline Service Co.', 'gpt-realtime-2.1');
    assert.match(session.instructions, new RegExp(AGE_GUIDANCE.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), mode);
  }

  const attic = systemInstruction('hvac', 'Northline Service Co.', {
    problem: 'No heat',
    duration: 'Just started today',
    extras: { systemType: 'Furnace', furnaceLocation: 'Attic' },
  });
  assert.match(attic, /never ask the homeowner to climb into the attic/i);
  assert.match(attic, /Ask the age verbally/);
  assert.match(attic, /completely okay and move on/);
});

test('mock calls ask age, reassure when unknown, and still close cleanly', () => {
  const results = runAllMockCalls();
  for (const result of results) {
    assert.equal(result.ok, true, result.id + ': ' + result.failures.join('; '));
  }
  const plumbing = MOCK_SCENARIOS.find((scenario) => scenario.id === 'plumbing');
  assert.ok(plumbing);
  const plumbingAssistant = plumbing!.turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.text).join('\n');
  assert.match(plumbingAssistant, /How old is the fixture or water heater/);
  assert.match(plumbingAssistant, /completely okay/);
  const appliance = MOCK_SCENARIOS.find((scenario) => scenario.id === 'appliance-repair');
  assert.match(appliance!.turns.map((turn) => turn.text).join('\n'), /About how old is the washer/);
  const fence = MOCK_SCENARIOS.find((scenario) => scenario.id === 'fence');
  assert.match(fence!.turns.map((turn) => turn.text).join('\n'), /About how old is the existing fence/);
});
