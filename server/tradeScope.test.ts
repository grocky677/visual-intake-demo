import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRADE_SLUGS } from '../shared/tradeSite';
import { greetingInstructions, kickoffText, nicheName, realtimeSession, systemInstruction, tradeLock } from '../shared/prompts';
import type { Mode } from '../shared/types';

const OWN: Record<Mode, RegExp[]> = {
  hvac: [/only for heating and cooling/, /thermostat/, /capacitor/, /Stay on this trade only/, /white Photo button/],
  'auto-body': [/only for auto body and detailing/, /bumper cover/, /door jamb/, /body labor hours/i, /Stay on this trade only/],
  plumbing: [/only for plumbing/, /solder/, /shut off|shutoff/i, /Stay on this trade only/],
  roofing: [/only for roofing/, /shingle/, /off the roof/, /Stay on this trade only/],
  electrical: [/only for electrical/, /not to open the panel|panel stays closed/i, /Stay on this trade only/],
  'appliance-repair': [/only for appliance repair/, /sealed system/, /model sticker/, /Stay on this trade only/],
};

/** Phrases that belong to some other trade. A locked session must not carry them. */
const FOREIGN: Record<Mode, RegExp[]> = {
  hvac: [/bumper cover/i, /auto body and detailing/i, /door jamb/i, /shingle/i, /solder/i, /sealed system/i, /only for plumbing/i, /only for roofing/i, /only for electrical/i, /only for appliance/i],
  'auto-body': [/furnace/i, /thermostat/i, /capacitor/i, /heat pump/i, /shingle/i, /solder/i, /sealed system/i, /only for heating/i, /only for plumbing/i],
  plumbing: [/furnace/i, /thermostat/i, /bumper cover/i, /shingle/i, /capacitor/i, /heat pump/i, /sealed system/i, /door jamb/i],
  roofing: [/furnace/i, /thermostat/i, /bumper cover/i, /capacitor/i, /solder/i, /sealed system/i, /heat pump/i, /door jamb/i],
  electrical: [/furnace/i, /thermostat/i, /bumper cover/i, /shingle/i, /capacitor/i, /solder/i, /sealed system/i, /heat pump/i, /door jamb/i],
  'appliance-repair': [/furnace/i, /thermostat/i, /bumper cover/i, /shingle/i, /capacitor/i, /solder/i, /heat pump/i, /door jamb/i],
};

test('each live session prompt stays on its own trade and keeps the same voice', () => {
  for (const mode of TRADE_SLUGS) {
    const session = realtimeSession(mode, 'Northline Service Co.', 'gpt-realtime-2.1');
    const text = session.instructions;
    assert.equal(systemInstruction(mode, 'Northline Service Co.' ).includes(tradeLock(mode)), true, mode);
    for (const pattern of OWN[mode]) assert.match(text, pattern, mode + ' missing ' + pattern);
    for (const pattern of FOREIGN[mode]) assert.doesNotMatch(text, pattern, mode + ' drifted via ' + pattern);
    assert.match(text, /Take your time, I am right here/);
    assert.match(text, /one question at a time/i);
    assert.match(text, /Have a great rest of your day/);
    assert.match(text, /Never quote a price/);
    assert.doesNotMatch(text, /\$\d/);
    assert.match(greetingInstructions(mode, 'Northline'), new RegExp('only for ' + nicheName(mode)));
    assert.match(kickoffText(mode), new RegExp('Stay on ' + nicheName(mode)));
    const transcription = session.audio.input.transcription as { prompt?: string };
    const prompt = transcription.prompt || '';
    if (mode === 'hvac') assert.match(prompt, /TXV/);
    if (mode !== 'hvac') assert.doesNotMatch(prompt, /TXV|furnace|thermostat/);
    if (mode !== 'auto-body') assert.doesNotMatch(prompt, /bumper cover|VIN/);
  }
});
