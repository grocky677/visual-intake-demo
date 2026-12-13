import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECORDER_AUDIO_BPS, RECORDER_VIDEO_BPS } from '../shared/callMedia';
import { emptyHvacDraft, hvacCallPlan, surveyToIntake, type HvacDraft } from '../shared/hvacSurvey';
import { cleanIntake, intakeFields, missingIntake } from '../shared/intake';
import { greetingInstructions, realtimeSession } from '../shared/prompts';

function draft(partial: Partial<HvacDraft> & { category: string; symptom?: string; duration?: string; answers?: Record<string, string> }): HvacDraft {
  const base = emptyHvacDraft();
  return {
    ...base,
    ...partial,
    answers: { systemType: 'Furnace', comfort: 'We can wait', urgency: 'This week is fine', ...(partial.answers || {}) },
    contact: {
      name: 'Jordan Lee',
      phone: '7165550134',
      email: 'Jordan@Example.com',
      address: '18 Willow Ave, Lewiston, NY',
      accessNotes: 'Side gate, dog in the yard',
      ...partial.contact,
    },
  };
}

test('warm air, a cold furnace, a gas smell, and not sure each get a different call', () => {
  const warm = surveyToIntake(draft({
    category: 'Cooling / AC',
    symptom: 'AC is blowing warm air',
    duration: 'A few days',
    answers: { systemType: 'Central AC', outdoor: 'Outdoor unit is not running', filter: 'Overdue or dirty', comfort: 'House is too hot' },
  }));
  const cold = surveyToIntake(draft({
    category: 'Heating',
    symptom: 'Furnace is blowing cold air',
    duration: 'Just started today',
    answers: { systemType: 'Furnace', error: 'Yes, I can see a code or blinking light', filter: 'Overdue or dirty', comfort: 'House is uncomfortably cold' },
  }));
  const gas = surveyToIntake(draft({
    category: 'Strange noise, smell, or leak',
    symptom: 'Gas smell or rotten egg odor',
    duration: 'Just started today',
    answers: { where: 'Indoor furnace or air handler', happening: 'Yes, right now', comfort: 'I left the area' },
  }));
  const unsure = surveyToIntake(draft({
    category: "I'm not sure what's wrong",
    duration: 'Not sure',
    answers: { area: 'Nothing specific yet', systemType: 'Not sure', comfort: 'We can wait for a normal visit', noticed: 'The house just feels off' },
  }));

  const warmPlan = hvacCallPlan(warm)!;
  const coldPlan = hvacCallPlan(cold)!;
  const gasPlan = hvacCallPlan(gas)!;
  const unsurePlan = hvacCallPlan(unsure)!;
  assert.equal(warmPlan.key, 'cooling-warm');
  assert.equal(coldPlan.key, 'heating-cold');
  assert.equal(gasPlan.key, 'gas');
  assert.equal(unsurePlan.key, 'unsure');
  assert.notEqual(warmPlan.opening, coldPlan.opening);
  assert.notEqual(warmPlan.opening, unsurePlan.opening);
  assert.match(warmPlan.opening, /Cool/);
  assert.match(warmPlan.camera.join('\n'), /Outdoor condenser/);
  assert.match(warmPlan.camera.join('\n'), /Filter/);
  assert.doesNotMatch(coldPlan.shots.map((shot) => shot.label).join(' '), /Outdoor condenser/);
  assert.match(coldPlan.camera.join('\n'), /panel closed/i);
  assert.match(coldPlan.camera.join('\n'), /Error light/);
  assert.equal(gasPlan.safetyFirst, true);
  assert.match(gasPlan.opening, /leave/i);
  assert.equal(unsurePlan.unsure, true);
  for (const phrase of ['thermostat', 'access path', 'furnace or air handler', 'outdoor unit']) {
    assert.match(unsurePlan.opening + '\n' + unsurePlan.camera.join('\n'), new RegExp(phrase, 'i'));
  }

  const warmSession = realtimeSession('hvac', 'Northline', 'gpt-realtime-2.1', { intake: warm, customerName: 'Jordan Lee', customerPhone: '7165550134' });
  assert.match(warmSession.instructions, /blowing warm air/);
  assert.match(warmSession.instructions, /Outdoor condenser/);
  assert.match(warmSession.instructions, /Do not re-ask/);
  assert.match(warmSession.instructions, /Jordan Lee/);
  assert.match(warmSession.instructions, /18 Willow Ave/);
  assert.doesNotMatch(warmSession.instructions, /flue or vent pipe/);
  const warmHello = greetingInstructions('hvac', 'Northline', false, warm, 'Jordan Lee');
  assert.match(warmHello, /warm air/);
  assert.match(warmHello, /Do not start a generic tour/);
  assert.match(warmHello, /Jordan/);

  const coldHello = greetingInstructions('hvac', 'Northline', false, cold, 'Jordan Lee');
  assert.match(coldHello, /cold air|not warm|blowing cold/i);
  assert.match(coldHello, /Heat/);
  assert.match(coldHello, /do not start on the outdoor condenser/i);

  const gasHello = greetingInstructions('hvac', 'Northline', false, gas, 'Jordan Lee');
  assert.match(gasHello, /gas/i);
  assert.match(gasHello, /leave/i);

  const unsureHello = greetingInstructions('hvac', 'Northline', false, unsure, 'Jordan Lee');
  assert.match(unsureHello, /not sure/i);
  assert.match(unsureHello, /quote walkthrough|access path/i);
  assert.match(greetingInstructions('hvac', 'Northline Service Co.'), /thermostat/);

  const hinted = surveyToIntake(draft({
    category: "I'm not sure what's wrong",
    duration: 'A few days',
    answers: { area: 'Cooling seems off', systemType: 'Not sure', comfort: 'Not sure' },
  }));
  const hintedPlan = hvacCallPlan(hinted)!;
  assert.equal(hintedPlan.unsure, true);
  assert.match(hintedPlan.greetingFocus, /Cooling seems off/);
  assert.match(hintedPlan.camera.join('\n'), /Access path/);
  assert.match(hintedPlan.camera.join('\n'), /Outdoor unit/);
});

test('survey answers and contact details survive cleaning and land on the job fields', () => {
  const intake = surveyToIntake(draft({
    category: 'Cooling / AC',
    symptom: 'AC is blowing warm air',
    duration: 'A few days',
    answers: { systemType: 'Central AC', filter: 'Overdue or dirty' },
  }));
  const cleaned = cleanIntake('hvac', intake);
  assert.ok(cleaned);
  assert.deepEqual(missingIntake('hvac', cleaned!), []);
  const fields = intakeFields('hvac', cleaned);
  assert.equal(fields['Pre-call: Symptom'], 'AC is blowing warm air');
  assert.equal(fields['Pre-call: Email'], 'jordan@example.com');
  assert.equal(fields['Pre-call: Street address'], '18 Willow Ave, Lewiston, NY');
  assert.equal(fields['Pre-call: Access notes'], 'Side gate, dog in the yard');
  assert.equal(fields['Pre-call: System type'], 'Central AC');
  assert.equal(cleanIntake('hvac', { extras: { systemType: 'Spaceship' } }), null);
});

test('walkthrough encoding stays in the readable range', () => {
  assert.ok(RECORDER_VIDEO_BPS >= 1_200_000 && RECORDER_VIDEO_BPS <= 2_000_000);
  assert.ok(RECORDER_AUDIO_BPS >= 64_000 && RECORDER_AUDIO_BPS <= 128_000);
});
