import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALL_AUDIO_CONSTRAINTS, measureLatency, nextVoicePath, shouldRollSession } from '../shared/callMedia';
import { captureQualityScore, missedShotLabels } from '../shared/crm';
import { assessFrame } from '../shared/frameQuality';
import { TRADE_KEYTERMS } from '../shared/glossary';
import { CATALOG_VERSION, mathAudit, priceQuote, rateCardFor } from '../shared/pricing';
import { greetingInstructions, realtimeSession, TURN_DETECTION_LADDER } from '../shared/prompts';
import { bookingSlots, slotAllowed } from '../shared/slots';
import { classifyHvac } from './analyze';
import { seal, openSealed } from './crypto';
import { bindPlaceholders, postgresSsl } from './db';
import { livekitToken, verifyHmac } from './integrations';
import { rateLimit, resetRateLimits } from './limit';
import { mediaDriver, signS3Put } from './media';
import { deliveryConfig } from './notify';
import { redactLog } from './redact';
import { createHmac } from 'node:crypto';

test('Priya-style capacitor text is not classified as a burnt fuse', () => {
  const blob = 'not cooling. outdoor unit hums and the fan is not spinning. the capacitor looks swollen. no burnt smell. thermostat is set to cool.';
  assert.equal(classifyHvac(blob), 'capacitor');
  assert.equal(classifyHvac('no heat. burnt smell. black 3a fuse and scorch on the control board. blower does not start.'), 'fuse');
});

test('required shots, glossary size, noisy-room audio, and patient vad', () => {
  assert.deepEqual(missedShotLabels('hvac', ['Thermostat', 'Outdoor unit']), [
    'Data plate / model and serial',
    'Close-up of the issue, wiring, or capacitor',
  ]);
  assert.equal(captureQualityScore('auto-body', ['Wide vehicle angle', 'Close-up of the damage', 'Adjacent panel or gap', 'VIN on the door jamb']), 100);
  assert.ok(TRADE_KEYTERMS.length > 20 && TRADE_KEYTERMS.length <= 100);
  assert.equal(CALL_AUDIO_CONSTRAINTS.noiseSuppression, true);
  assert.equal(CALL_AUDIO_CONSTRAINTS.echoCancellation, true);
  assert.equal(CALL_AUDIO_CONSTRAINTS.autoGainControl, true);
  assert.equal(TURN_DETECTION_LADDER[0].type, 'semantic_vad');
  assert.match(greetingInstructions('hvac', 'Northline'), /recorded to prepare their estimate/);
  assert.match(greetingInstructions('hvac', 'Northline', true), /not to save a recording/);
  assert.match(realtimeSession('hvac', 'N', 'm').instructions, /capacitor/);
  assert.match(realtimeSession('auto-body', 'N', 'm').instructions, /bumper cover/);
  const transcription = realtimeSession('hvac', 'N', 'm').audio.input.transcription as { prompt?: string };
  assert.match(transcription.prompt || '', /TXV/);
});

test('frame coaching distinguishes dark, glare, and blur', () => {
  const dark = assessFrame(new Uint8ClampedArray(64 * 48 * 4).fill(8), 64, 48);
  assert.equal(dark.hint, 'dark');
  const glarePixels = new Uint8ClampedArray(64 * 48 * 4);
  for (let i = 0; i < glarePixels.length; i += 4) {
    glarePixels[i] = 250;
    glarePixels[i + 1] = 250;
    glarePixels[i + 2] = 250;
    glarePixels[i + 3] = 255;
  }
  assert.equal(assessFrame(glarePixels, 64, 48).hint, 'glare');
  const varied = new Uint8ClampedArray(64 * 48 * 4);
  for (let i = 0; i < varied.length; i += 4) {
    const on = (i / 4) % 2 === 0 ? 20 : 200;
    varied[i] = on;
    varied[i + 1] = on;
    varied[i + 2] = on;
    varied[i + 3] = 255;
  }
  assert.equal(assessFrame(varied, 64, 48).hint, 'ok');
});

test('quote math audit records the catalog version and the integer totals', () => {
  const card = rateCardFor('hvac');
  const priced = priceQuote(
    [{ id: 'd', code: 'DIAG', description: 'Diagnostic', kind: 'diagnostic', scenario: 'base', qtyHundredths: 100, taxable: false, creditsTowardRepair: true, notes: '', priceSource: 'card' }],
    card,
  );
  const audit = mathAudit(priced, 10);
  assert.equal(audit.catalogVersion, CATALOG_VERSION);
  assert.equal(audit.computedAt, 10);
  assert.equal(audit.grandLowCents, priced.grandLowCents);
  assert.equal(audit.lines[0]?.code, 'DIAG');
});

test('postgres ssl, placeholders, redaction, limits, hmac, and optional adapters stay off without secrets', () => {
  assert.deepEqual(postgresSsl('postgres://user:secret@dpg-abc.oregon-postgres.render.com/visual'), { rejectUnauthorized: false });
  assert.equal(postgresSsl('postgres://user:secret@localhost:5432/visual'), false);
  assert.equal(bindPlaceholders('SELECT * FROM briefs WHERE id = ? AND mode = ?'), 'SELECT * FROM briefs WHERE id = $1 AND mode = $2');
  const redacted = redactLog('key sk-testsecret123 phone (716) 555-0142 mail a@b.co postgres://u:hunter2@db.example/app');
  assert.equal(redacted.includes('hunter2'), false);
  assert.equal(redacted.includes('sk-testsecret123'), false);
  assert.match(redacted, /\[phone\]/);
  assert.match(redacted, /\[email\]/);
  resetRateLimits();
  assert.equal(rateLimit('t', 2, 1000, 0).ok, true);
  assert.equal(rateLimit('t', 2, 1000, 10).ok, true);
  assert.equal(rateLimit('t', 2, 1000, 20).ok, false);
  const raw = Buffer.from('{"ok":true}');
  const sig = createHmac('sha256', 'hook').update(raw).digest('hex');
  assert.equal(verifyHmac('hook', raw, sig), true);
  assert.equal(verifyHmac('hook', raw, 'nope'), false);
  delete process.env.DATABASE_URL;
  delete process.env.S3_BUCKET;
  delete process.env.S3_ACCESS_KEY_ID;
  delete process.env.S3_SECRET_ACCESS_KEY;
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;
  delete process.env.QUOTE_WEBHOOK_URL;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_FROM_NUMBER;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_FROM;
  assert.equal(mediaDriver(), 'local');
  assert.equal(livekitToken('room', 'customer'), null);
  assert.deepEqual(deliveryConfig(), { webhook: false, twilio: false, smtp: false });
  process.env.LIVEKIT_URL = 'wss://example.livekit.cloud';
  process.env.LIVEKIT_API_KEY = 'key';
  process.env.LIVEKIT_API_SECRET = 'secret';
  const token = livekitToken('room-1', 'customer');
  assert.equal(token?.split('.').length, 3);
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;
  const signature = signS3Put({ key: 'shots/1.jpg', payload: Buffer.from('abc'), now: new Date('2026-01-01T00:00:00Z'), secret: 'secret', region: 'auto' });
  assert.equal(signature, signS3Put({ key: 'shots/1.jpg', payload: Buffer.from('abc'), now: new Date('2026-01-01T00:00:00Z'), secret: 'secret', region: 'auto' }));
});

test('encryption is a no-op without a key and round-trips when a key is set', () => {
  delete process.env.DATA_ENCRYPTION_KEY;
  assert.equal(seal(Buffer.from('plain')).toString(), 'plain');
  process.env.DATA_ENCRYPTION_KEY = 'a-long-enough-test-key';
  const sealed = seal(Buffer.from('plain-photo'));
  assert.notEqual(sealed.toString(), 'plain-photo');
  assert.equal(openSealed(sealed).toString(), 'plain-photo');
  delete process.env.DATA_ENCRYPTION_KEY;
});

test('session rollover, latency, booking windows, and voice fallback are deterministic', () => {
  assert.equal(shouldRollSession(0, 10_000), false);
  assert.equal(shouldRollSession(1_000, 1_000 + 12 * 60 * 1000), true);
  assert.equal(measureLatency(1_000, 1_450), 450);
  assert.equal(measureLatency(1_000, 50_000), null);
  const slots = bookingSlots(Date.UTC(2026, 11, 11, 15, 0, 0));
  assert.equal(slots.length, 4);
  assert.equal(slotAllowed(slots[0]!.start, Date.UTC(2026, 11, 11, 15, 0, 0)), true);
  assert.equal(new Date(slots[0]!.start).getHours(), 9);
  assert.match(slots[0]!.label, /9:00–11:00/);
  assert.equal(nextVoicePath('realtime', 2), 'websocket');
  assert.equal(nextVoicePath('websocket', 5), 'notes');
});
