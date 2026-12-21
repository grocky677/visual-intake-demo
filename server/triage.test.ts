import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_BUSINESS_NAME, cleanBusinessName } from '../shared/clean';
import { practiceSteps } from '../shared/practice';
import { liveSetupMessage } from '../shared/prompts';
import { buildLocalBrief, captureAge, safetyBanner, sanitizeAssessment } from '../shared/triage';
import type { TranscriptLine } from '../shared/types';

function line(role: TranscriptLine['role'], text: string): TranscriptLine {
  return { role, text, at: 1 };
}

test('business names lose control characters and keep a fallback', () => {
  assert.equal(cleanBusinessName('Northline Service Co.'), 'Northline Service Co.');
  assert.equal(cleanBusinessName('A&B Heating'), 'A&B Heating');
  assert.equal(cleanBusinessName('   '), DEFAULT_BUSINESS_NAME);
  assert.equal(cleanBusinessName('Bad\nName<script>'), 'Bad Name script');
});

test('practice coaching never quotes a price and states the safety limits', () => {
  const hvac = practiceSteps('hvac', 'Northline Service Co.').map((step) => step.caption).join('\n');
  assert.match(hvac, /not a price quote/i);
  assert.match(hvac, /refrigerant/i);
  assert.match(hvac, /gas utility/i);
  assert.doesNotMatch(hvac, /\$\d/);
  const auto = practiceSteps('auto-body', 'Northline').map((step) => step.caption).join('\n');
  assert.match(auto, /binding quote/i);
  assert.match(auto, /VIN/);
  assert.doesNotMatch(auto, /\$\d/);
});

test('live setup tells Gemini not to quote or give unsafe repair advice', () => {
  const message = liveSetupMessage('hvac', 'Northline Service Co.', 'gemini-4-live');
  const text = message.setup.systemInstruction.parts[0].text;
  assert.equal(message.setup.model, 'models/gemini-4-live');
  assert.match(text, /Never quote a price/i);
  assert.match(text, /refrigerant/i);
  assert.match(text, /gas/i);
  assert.match(text, /electrical/i);
  assert.match(text, /visual dispatch and triage/i);
  assert.doesNotMatch(text, /\$\d/);
});

test('assistant mentions of gas do not create an emergency', () => {
  const transcript = practiceSteps('hvac', 'Northline').map((step) => line('assistant', step.caption));
  const brief = buildLocalBrief({
    mode: 'hvac',
    customerName: '',
    transcript,
    snapshotLabels: ['Thermostat'],
  });
  assert.equal(brief.urgency, 'standard');
  assert.equal(brief.fields.issueType, 'General visual triage');
  assert.equal(safetyBanner('hvac', ''), null);
  assert.match(brief.summary, /Saved frames: Thermostat/);
  assert.match(brief.prepNotes, /not a binding quote/i);
  assert.doesNotMatch(`${brief.summary} ${brief.prepNotes}`, /\$\d/);
});

test('a spoken cooling complaint with an error code becomes an urgent HVAC brief', () => {
  const brief = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Elena Ward',
    transcript: [
      line('assistant', 'If you smell gas, leave the area and call your gas utility.'),
      line('user', 'The thermostat says E5 and the house is not cooling. It is a Carrier. Model number 24ACC636A003. Serial number 3421E18920.'),
    ],
    snapshotLabels: ['Thermostat', 'Data plate'],
  });
  assert.equal(brief.urgency, 'urgent');
  assert.equal(brief.fields.errorCode, 'E5');
  assert.equal(brief.fields.brand, 'Carrier');
  assert.equal(brief.fields.model, '24ACC636A003');
  assert.equal(brief.fields.serial, '3421E18920');
  assert.equal(brief.fields.issueType, 'Not cooling');
  assert.equal(brief.fields.age, '');
  assert.match(brief.headline, /Not cooling/);
  assert.match(brief.headline, /E5/);
  assert.match(brief.summary, /Elena Ward/);
});

test('gas odor, extreme weather, and an active leak are emergencies', () => {
  const gas = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Sam',
    transcript: [line('user', 'I smell gas near the furnace.')],
    snapshotLabels: [],
  });
  assert.equal(gas.urgency, 'emergency');
  assert.match(gas.headline, /Gas odor/);
  assert.match(safetyBanner('hvac', 'I smell gas near the furnace.') ?? '', /gas utility/i);

  const cold = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Sam',
    transcript: [line('user', 'We have no heat and it is freezing outside, below zero.')],
    snapshotLabels: [],
  });
  assert.equal(cold.urgency, 'emergency');

  const leak = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Sam',
    transcript: [line('user', 'There is an active water leak pouring from the air handler.')],
    snapshotLabels: [],
  });
  assert.equal(leak.urgency, 'emergency');
  assert.equal(leak.fields.equipmentType, 'Air handler');
});

test('auto body notes stay standard and keep the VIN, panel, and color', () => {
  const brief = buildLocalBrief({
    mode: 'auto-body',
    customerName: 'Chris Dalton',
    transcript: [
      line('user', 'It is a 2019 Honda Civic. The VIN is 1HGCM82633A004352 and there is a dent on the driver door. The car is silver.'),
    ],
    snapshotLabels: ['VIN sticker'],
  });
  assert.equal(brief.urgency, 'standard');
  assert.equal(brief.fields.vin, '1HGCM82633A004352');
  assert.equal(brief.fields.make, 'Honda');
  assert.equal(brief.fields.year, '2019');
  assert.equal(brief.fields.age, '2019');
  assert.equal(brief.fields.affectedPanels, 'Driver door');
  assert.equal(brief.fields.damageTypes, 'Dent');
  assert.equal(brief.fields.color, 'Silver');
  assert.match(brief.headline, /Driver door/);
  assert.match(brief.prepNotes, /not a binding quote/i);
  assert.doesNotMatch(brief.prepNotes, /\$\d/);
});

test('live-call brand, model, and age extract into brief fields, and unknown age stays empty', () => {
  assert.equal(captureAge('Carrier, about 12 years.'), '12 years');
  assert.equal(captureAge('I am not sure how old it is.'), '');
  const hvac = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Elena Ward',
    transcript: [line('user', 'It is a Carrier. Model number 24ACC636A003. About 12 years old.')],
    snapshotLabels: ['Data plate'],
  });
  assert.equal(hvac.fields.brand, 'Carrier');
  assert.equal(hvac.fields.model, '24ACC636A003');
  assert.equal(hvac.fields.age, '12 years');

  const unknown = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Elena Ward',
    transcript: [line('user', 'I am not sure how old the furnace is.')],
    snapshotLabels: [],
  });
  assert.equal(unknown.fields.age, '');

  const appliance = buildLocalBrief({
    mode: 'appliance-repair',
    customerName: 'Nia',
    transcript: [line('user', 'LG. Model number WM3500. About 8 years.')],
    snapshotLabels: ['Model sticker'],
  });
  assert.equal(appliance.fields.brand, 'LG');
  assert.equal(appliance.fields.model, 'WM3500');
  assert.equal(appliance.fields.age, '8 years');

  const roof = buildLocalBrief({
    mode: 'roofing',
    customerName: 'Pat',
    transcript: [line('user', 'The roof is about 18 years old.')],
    snapshotLabels: [],
  });
  assert.equal(roof.fields.age, '18 years');
});

test('price and DIY repair sentences are removed from the assessment', () => {
  const cleaned = sanitizeAssessment(
    'The unit is a Fieldline. You should recharge the refrigerant yourself by adding refrigerant. The quote is $450. A technician can confirm the fault on site. This is not a binding quote.',
    'Stage a visual diagnostic. No price was quoted.',
  );
  assert.doesNotMatch(cleaned, /recharge/i);
  assert.doesNotMatch(cleaned, /\$/);
  assert.match(cleaned, /not a binding quote/i);
  assert.match(cleaned, /technician can confirm/i);
});

test('no heat plus a burnt fuse is an urgent, safety-flagged electrical visit, not a plain no-heat call', () => {
  const brief = buildLocalBrief({
    mode: 'hvac',
    customerName: 'Pat',
    snapshotLabels: ['Thermostat'],
    transcript: [
      line('user', 'No heat, heater completely stopped working and I see a burnt fuse inside the furnace (just started today).'),
      line('user', 'I smelled a faint burnt plastic smell earlier today, but there is no smoke and no sparks. The breaker did not trip.'),
    ],
  });
  assert.equal(brief.urgency, 'urgent');
  assert.match(brief.fields.issueType, /burnt fuse/i);
  assert.match(brief.headline, /burnt fuse/i);
  assert.match(brief.summary, /Safety flag/);
  assert.match(brief.prepNotes, /Electrical safety visit/);
  assert.doesNotMatch(brief.prepNotes, /replace the fuse yourself|swap/i);
  assert.match(safetyBanner('hvac', 'there is a burnt fuse on the board') ?? '', /Do not touch or replace the fuse/);
});

test('smoke or sparks that are present are an emergency, but "no smoke and no sparks" is not', () => {
  const absent = buildLocalBrief({ mode: 'hvac', customerName: '', snapshotLabels: [], transcript: [line('user', 'The furnace is not heating. There is no smoke and no sparks, no flames either.')] });
  assert.equal(absent.urgency, 'urgent');
  assert.equal(safetyBanner('hvac', 'there is no smoke or sparks'), null);
  const present = buildLocalBrief({ mode: 'hvac', customerName: '', snapshotLabels: [], transcript: [line('user', 'I see sparks coming from the furnace and some smoke.')] });
  assert.equal(present.urgency, 'emergency');
  assert.match(safetyBanner('hvac', 'I see smoke') ?? '', /emergency services/);
});
