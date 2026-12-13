import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TURN_DETECTION_LADDER,
  buildRealtimeClientSecret,
  cleanResumeContext,
  greetingInstructions,
  resolveRealtimeVoice,
  resumeGreetingInstructions,
  systemInstruction,
} from '../shared/prompts';
import { resolveCedarProvider, resolveLiveProvider } from '../shared/provider';
import { cleanIntake, intakeFields, missingIntake } from '../shared/intake';
import { realtimeSession } from '../shared/prompts';
import { findRecording, saveRecordingPart, sniffContainer } from './recording';
import { floatToPcm16Base64, pcm16Base64ToFloat } from '../shared/pcm';
import { parseByteRange } from './recording';

test('byte ranges support a full file, a slice, and a suffix', () => {
  assert.equal(parseByteRange(undefined, 100), null);
  assert.deepEqual(parseByteRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseByteRange('bytes=100-120', 100), 'unsatisfiable');
  assert.equal(parseByteRange('notes', 100), 'unsatisfiable');
});

test('OpenAI realtime session interrupts on speech and can capture a shot', () => {
  const body = buildRealtimeClientSecret('hvac', 'Northline Service Co.', 'cedar', 'gpt-realtime-2.1');
  assert.equal(body.session.model, 'gpt-realtime-2.1');
  assert.equal(body.session.audio.output.voice, 'cedar');
  assert.equal((body.session.audio.input.turn_detection as { interrupt_response: boolean }).interrupt_response, false);
  assert.equal(body.session.tools[0].name, 'capture_clear_shot');
  assert.match(body.session.instructions, /Never quote a price/);
  assert.match(body.session.instructions, /refrigerant/);
  assert.match(body.session.instructions, /gas/);
  assert.match(body.session.instructions, /electrical/);
  assert.doesNotMatch(body.session.instructions, /\$\d/);
});

test('live provider prefers a pasted key, then OpenAI, then Gemini', () => {
  assert.deepEqual(
    resolveLiveProvider({ preference: 'auto', pastedKey: 'sk-test', openaiConfigured: false, geminiConfigured: true }),
    { provider: 'openai', key: 'sk-test' },
  );
  assert.deepEqual(
    resolveLiveProvider({ preference: 'auto', pastedKey: 'AIza-test', openaiConfigured: true, geminiConfigured: false }),
    { provider: 'gemini', key: 'AIza-test' },
  );
  assert.deepEqual(
    resolveLiveProvider({ preference: 'auto', pastedKey: '', openaiConfigured: true, geminiConfigured: true }),
    { provider: 'openai', key: '' },
  );
  assert.deepEqual(
    resolveLiveProvider({ preference: 'gemini', pastedKey: '', openaiConfigured: true, geminiConfigured: true }),
    { provider: 'gemini', key: '' },
  );
  assert.equal(
    resolveLiveProvider({ preference: 'auto', pastedKey: '', openaiConfigured: false, geminiConfigured: false }).provider,
    null,
  );
});

test('the live voice is locked to cedar no matter what is requested', () => {
  assert.equal(resolveRealtimeVoice(), 'cedar');
  assert.equal(resolveRealtimeVoice('marin', 'shimmer'), 'cedar');
  assert.equal(resolveRealtimeVoice('alloy'), 'cedar');
  const body = buildRealtimeClientSecret('auto-body', 'Shine Works', 'marin', 'gpt-realtime-2.1');
  assert.equal(body.session.audio.output.voice, 'cedar');
});

test('live calls never resolve to a demo or Gemini voice', () => {
  assert.deepEqual(resolveCedarProvider({ pastedKey: '', openaiConfigured: true, configLoaded: true }), { provider: 'openai', key: '' });
  // Config still loading (slow network or cold start): still OpenAI, never practice.
  assert.deepEqual(resolveCedarProvider({ pastedKey: '', openaiConfigured: false, configLoaded: false }), { provider: 'openai', key: '' });
  assert.deepEqual(resolveCedarProvider({ pastedKey: 'AIza-gemini', openaiConfigured: true, configLoaded: true }), { provider: 'openai', key: '' });
  assert.deepEqual(resolveCedarProvider({ pastedKey: 'sk-tab', openaiConfigured: false, configLoaded: true }), { provider: 'openai', key: 'sk-tab' });
  assert.deepEqual(resolveCedarProvider({ pastedKey: '', openaiConfigured: false, configLoaded: true }), { provider: null, key: '' });
});

test('a resumed session carries the call notes and tells the model not to re-greet', () => {
  const notes = 'Customer: It is a Carrier unit, about 12 years old.\nAssistant: Got it.\nPhotos already captured: Thermostat';
  const body = buildRealtimeClientSecret('hvac', 'Northline Service Co.', 'cedar', 'gpt-realtime-2.1', { resumeContext: notes });
  assert.match(body.session.instructions, /Reconnected call/);
  assert.match(body.session.instructions, /Do not greet again/);
  assert.match(body.session.instructions, /Carrier unit/);
  assert.match(body.session.instructions, /Photos already captured: Thermostat/);
  const fresh = buildRealtimeClientSecret('hvac', 'Northline Service Co.', 'cedar', 'gpt-realtime-2.1');
  assert.doesNotMatch(fresh.session.instructions, /Reconnected call/);
  assert.equal(cleanResumeContext('a\u0000b'), 'a b');
  assert.ok(cleanResumeContext('x'.repeat(5000)).length <= 2400);
  assert.match(resumeGreetingInstructions(), /Back with you/);
});

test('turn detection is patient and transcription can be turned off for compatibility', () => {
  const first = TURN_DETECTION_LADDER[0];
  assert.equal(first.type, 'semantic_vad');
  assert.equal(first.type === 'semantic_vad' && first.eagerness, 'low');
  const fallback = TURN_DETECTION_LADDER[1];
  assert.ok(fallback.type === 'server_vad' && fallback.silence_duration_ms >= 1100 && fallback.silence_duration_ms <= 1400);
  const off = buildRealtimeClientSecret('hvac', 'N', 'cedar', 'm', { transcription: false, turnDetection: fallback });
  assert.equal('transcription' in off.session.audio.input, false);
  assert.equal(off.session.audio.input.turn_detection, fallback);
});

test('prompts cover niche questions, patience, vision, and a warm closing', () => {
  const hvac = systemInstruction('hvac', 'Northline Service Co.');
  for (const phrase of [/heat pump/, /mini-split/, /boiler/, /brand, model/, /filter/, /short cycling/, /error code/, /breaker/, /how urgent/]) assert.match(hvac, phrase);
  const auto = systemInstruction('auto-body', 'Shine Works');
  for (const phrase of [/year, make, model, trim/, /insurance/, /warning lights/, /doors, hood, and trunk/, /prior repairs/, /timeline/, /paint transfer/, /panel gaps/]) assert.match(auto, phrase);
  for (const text of [hvac, auto]) {
    assert.match(text, /Take your time, I am right here/);
    assert.match(text, /Never repeat an instruction/);
    assert.match(text, /capture_clear_shot/);
    assert.match(text, /walkthrough video, the clear photos/);
    assert.match(text, /Have a great rest of your day/);
    assert.match(text, /one question at a time/i);
    assert.doesNotMatch(text, /\$\d/);
  }
  assert.match(greetingInstructions('hvac', 'Northline Service Co.'), /thermostat/);
  assert.match(greetingInstructions('auto-body', 'Shine Works'), /driver-side corner/);
});

test('the assistant is never interrupted: interrupt_response is false everywhere, and it finishes sentences', () => {
  for (const shape of TURN_DETECTION_LADDER) assert.equal(shape.interrupt_response, false);
  const ws = realtimeSession('hvac', 'N', 'gpt-realtime-2.1', {}, true);
  assert.equal((ws.audio.input.turn_detection as { interrupt_response: boolean }).interrupt_response, false);
  assert.deepEqual(ws.audio.input.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(ws.audio.output.voice, 'cedar');
  assert.match(ws.instructions, /Always finish your full sentence/);
  assert.match(ws.instructions, /repeat it clearly and completely/);
  assert.match(ws.instructions, /tap the white Photo button/);
});

test('pre-call form is cleaned, validated per niche, fed to the model, and saved on the brief', () => {
  const intake = cleanIntake('hvac', { problem: 'Furnace blows cold air', duration: 'A few days', extras: { systemType: 'Furnace', equipment: 'Carrier, 10 years', bogus: 'x' } });
  assert.ok(intake);
  assert.deepEqual(missingIntake('hvac', intake!), []);
  assert.deepEqual(missingIntake('auto-body', { problem: '', duration: '', extras: {} }).length, 4);
  assert.equal(cleanIntake('hvac', { extras: { systemType: 'Spaceship' } }), null);
  const session = realtimeSession('hvac', 'N', 'm', { intake });
  assert.match(session.instructions, /Furnace blows cold air/);
  assert.match(session.instructions, /Do not re-ask/);
  const fields = intakeFields('hvac', intake);
  assert.equal(fields['Pre-call: How long'], 'A few days');
  assert.equal(fields['Pre-call: System type'], 'Furnace');
});

test('recordings are stored by their real container, and websocket audio round-trips as 24 kHz PCM16', () => {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
  assert.equal(sniffContainer(mp4, ''), 'mp4');
  assert.equal(sniffContainer(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(40)]), 'video/mp4'), 'webm');
  const tone = new Float32Array(4800).map((_, i) => Math.sin(i / 10) * 0.5);
  const back = pcm16Base64ToFloat(floatToPcm16Base64(tone, 48000, 24000));
  assert.equal(back.length, 2400);
  assert.ok(Math.abs(back[100] - tone[200]) < 0.01);
});

test('prompts: burnt fuse safety script, one-time gas question, never swap the fuse', () => {
  const text = realtimeSession('hvac', 'N', 'gpt-realtime-2.1', {}).instructions;
  assert.match(text, /not to touch, test, or replace the fuse/);
  assert.match(text, /Never tell them to pull, swap, or bypass a fuse/);
  assert.match(text, /at most once per call/);
});

test('a recording uploaded in slices is joined once every slice arrives, and a re-sent slice is harmless', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-rec-'));
  process.env.DATA_DIR = dir;
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 7)]);
  const a = webm.subarray(0, 90);
  const b = webm.subarray(90);
  assert.equal(saveRecordingPart('abc-1', 0, 2, a, 'video/webm'), 'partial');
  assert.equal(saveRecordingPart('abc-1', 0, 2, a, 'video/webm'), 'partial');
  assert.equal(saveRecordingPart('abc-1', 9, 2, b, 'video/webm'), null);
  const done = saveRecordingPart('abc-1', 1, 2, b, 'video/webm');
  assert.deepEqual(done, { mime: 'video/webm' });
  assert.equal(fs.readFileSync(findRecording('abc-1')!.file).length, webm.length);
  assert.equal(saveRecordingPart('../x', 0, 1, a, ''), null);
  assert.equal(saveRecordingPart('abc-1', 0, 1, a, 'video/webm', '../evil'), null);
  const ordered = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(120, 9)]);
  const head = ordered.subarray(0, 50);
  const tail = ordered.subarray(50);
  assert.equal(saveRecordingPart('abc-3', 1, 2, tail, 'video/webm', 'order1'), 'partial');
  const joined = saveRecordingPart('abc-3', 0, 2, head, 'video/webm', 'order1');
  assert.deepEqual(joined, { mime: 'video/webm' });
  assert.equal(fs.readFileSync(findRecording('abc-3')!.file).length, ordered.length);
  const stranger = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(40, 2)]);
  assert.equal(saveRecordingPart('abc-4', 0, 2, stranger, 'video/webm', 'other'), 'partial');
  assert.equal(saveRecordingPart('abc-4', 1, 2, tail, 'video/webm', 'keep'), 'partial');
  const kept = saveRecordingPart('abc-4', 0, 2, head, 'video/webm', 'keep');
  assert.deepEqual(kept, { mime: 'video/webm' });
  assert.equal(fs.readFileSync(findRecording('abc-4')!.file).length, ordered.length);
});
