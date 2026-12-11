import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRealtimeClientSecret, greetingInstructions, resolveRealtimeVoice } from '../shared/prompts';
import { resolveLiveProvider } from '../shared/provider';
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
  assert.equal(body.session.audio.input.turn_detection.interrupt_response, true);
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

test('voice defaults to cedar and only accepts supported Realtime voices', () => {
  assert.equal(resolveRealtimeVoice(undefined, undefined), 'cedar');
  assert.equal(resolveRealtimeVoice('', ''), 'cedar');
  assert.equal(resolveRealtimeVoice('verse', 'marin'), 'verse');
  assert.equal(resolveRealtimeVoice('nonsense', 'marin'), 'marin');
  assert.equal(resolveRealtimeVoice('nonsense', 'also-bad'), 'cedar');
});

test('greeting tells the model to speak first and names the business and first target', () => {
  const hvac = greetingInstructions('hvac', 'Northline Service Co.');
  assert.match(hvac, /Greet the customer warmly/);
  assert.match(hvac, /Northline Service Co\./);
  assert.match(hvac, /thermostat/);
  assert.match(greetingInstructions('auto-body', 'Shine Works'), /driver-side corner/);
});
