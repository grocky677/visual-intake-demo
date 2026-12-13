import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { deterministicOverview } from './overview';
import { bookingBaseUrl, bookingPageUrl, businessNameFor } from './bookingLink';
import { isAllowedPublicOrigin, modeFromTradeLabel, tradeLockedByOrigin } from './cors';
import { FENCE_RATE_CARD } from '../shared/templates';
import { linearFeetFrom, postCount, quoteFence, type FenceJob } from '../shared/fenceQuote';
import { tradeHeadline } from '../shared/tradeSite';
import { isMode } from '../shared/types';

const full: FenceJob = {
  material: 'wood-privacy',
  heightFt: 6,
  linearFeet: 150,
  walkGates: 1,
  driveGates: 1,
  removalFeet: 150,
  slope: true,
  rocky: true,
  permit: true,
  survey: true,
};

test('the fence price book matches the published 2025 and 2026 ranges', () => {
  assert.equal(FENCE_RATE_CARD.partsMarkupBps, 0);
  assert.equal(FENCE_RATE_CARD.minQuoteCents, 75_000);
  assert.equal(FENCE_RATE_CARD.taxRateBps, 800);
  assert.deepEqual(
    [FENCE_RATE_CARD.parts['WOOD-6'].lowCents, FENCE_RATE_CARD.parts['WOOD-6'].highCents],
    [2_800, 4_500],
  );
  assert.deepEqual(
    [FENCE_RATE_CARD.parts['CHAIN-4'].lowCents, FENCE_RATE_CARD.parts['CHAIN-4'].highCents],
    [1_200, 2_200],
  );
  assert.deepEqual(
    [FENCE_RATE_CARD.parts['GATE-WALK'].lowCents, FENCE_RATE_CARD.parts['GATE-WALK'].highCents],
    [20_000, 60_000],
  );
  assert.deepEqual(
    [FENCE_RATE_CARD.parts['GATE-DRIVE'].lowCents, FENCE_RATE_CARD.parts['GATE-DRIVE'].highCents],
    [55_000, 150_000],
  );
  assert.deepEqual([FENCE_RATE_CARD.parts.TEAROUT.lowCents, FENCE_RATE_CARD.parts.TEAROUT.highCents], [300, 800]);
  assert.deepEqual([FENCE_RATE_CARD.parts.SLOPE.lowCents, FENCE_RATE_CARD.parts.SLOPE.highCents], [400, 800]);
  assert.deepEqual([FENCE_RATE_CARD.parts.ROCK.lowCents, FENCE_RATE_CARD.parts.ROCK.highCents], [300, 800]);
  assert.deepEqual([FENCE_RATE_CARD.parts.PERMIT.lowCents, FENCE_RATE_CARD.parts.PERMIT.highCents], [7_500, 50_000]);
  assert.deepEqual([FENCE_RATE_CARD.parts.SURVEY.lowCents, FENCE_RATE_CARD.parts.SURVEY.highCents], [30_000, 75_000]);
  assert.deepEqual(
    [FENCE_RATE_CARD.parts['POST-CONCRETE'].lowCents, FENCE_RATE_CARD.parts['POST-CONCRETE'].highCents],
    [800, 1_500],
  );
  assert.ok(FENCE_RATE_CARD.parts['WOOD-4'].lowCents < FENCE_RATE_CARD.parts['WOOD-6'].lowCents);
  assert.ok(FENCE_RATE_CARD.parts['WOOD-4'].highCents <= FENCE_RATE_CARD.parts['WOOD-6'].lowCents);
});

test('a fence estimate is linear feet times the material and height, plus gates, removal, and adders', () => {
  const priced = quoteFence(full);
  const run = priced.lines.find((line) => line.code === 'WOOD-6');
  assert.equal(run?.lowCents, 150 * 2_800);
  assert.equal(run?.highCents, 150 * 4_500);
  assert.match(run?.description || '', /posts set in concrete/);
  assert.match(run?.notes || '', /not added again/);
  assert.equal(priced.lines.find((line) => line.code === 'GATE-WALK')?.lowCents, 20_000);
  assert.equal(priced.lines.find((line) => line.code === 'GATE-DRIVE')?.highCents, 150_000);
  assert.equal(priced.lines.find((line) => line.code === 'TEAROUT')?.lowCents, 150 * 300);
  assert.equal(priced.lines.find((line) => line.code === 'SLOPE')?.highCents, 150 * 800);
  assert.equal(priced.lines.find((line) => line.code === 'ROCK')?.lowCents, 150 * 300);
  assert.equal(priced.lines.find((line) => line.code === 'PERMIT')?.lowCents, 7_500);
  assert.equal(priced.lines.find((line) => line.code === 'SURVEY')?.highCents, 75_000);
  assert.equal(priced.lines.some((line) => line.code === 'MIN-JOB'), false);
  assert.equal(priced.lines.some((line) => line.code === 'POST-CONCRETE'), false);
  assert.equal(priced.subtotalLowCents, 682_500);
  assert.equal(priced.subtotalHighCents, 1_370_000);
  assert.equal(priced.taxLowCents, 54_600);
  assert.equal(priced.taxHighCents, 109_600);
  assert.equal(priced.grandLowCents, 737_100);
  assert.equal(priced.grandHighCents, 1_479_600);
  assert.equal(postCount(150), Math.ceil(150 / 8) + 1);
});

test('a short run is raised to the minimum job charge, and a taller fence costs more per foot', () => {
  const tiny = quoteFence({
    material: 'chain-link',
    heightFt: 4,
    linearFeet: 10,
    walkGates: 0,
    driveGates: 0,
    removalFeet: 0,
    slope: false,
    rocky: false,
    permit: false,
    survey: false,
  });
  assert.equal(tiny.lines.find((line) => line.code === 'CHAIN-4')?.lowCents, 12_000);
  assert.equal(tiny.subtotalLowCents, 75_000);
  assert.equal(tiny.subtotalHighCents, 75_000);
  assert.equal(tiny.grandLowCents, 81_000);
  assert.equal(tiny.grandHighCents, 81_000);

  const straddling = quoteFence({
    material: 'chain-link',
    heightFt: 4,
    linearFeet: 50,
    walkGates: 0,
    driveGates: 0,
    removalFeet: 0,
    slope: false,
    rocky: false,
    permit: false,
    survey: false,
  });
  assert.equal(straddling.subtotalLowCents, 75_000);
  assert.equal(straddling.subtotalHighCents, 50 * 2_200);
  assert.equal(straddling.grandLowCents, 81_000);
  assert.equal(straddling.grandHighCents, 110_000 + 8_800);

  const compared: FenceJob = {
    material: 'wood-privacy',
    heightFt: 4,
    linearFeet: 100,
    walkGates: 0,
    driveGates: 0,
    removalFeet: 0,
    slope: false,
    rocky: false,
    permit: false,
    survey: false,
  };
  const shorter = quoteFence(compared);
  const taller = quoteFence({ ...compared, heightFt: 6 });
  assert.ok(shorter.subtotalLowCents < taller.subtotalLowCents);
});

test('footage can be linear feet or a yard size', () => {
  assert.equal(linearFeetFrom('about 150 linear feet and a 6 ft fence'), 150);
  assert.equal(linearFeetFrom('40 x 60'), 200);
  assert.equal(linearFeetFrom('80'), 80);
  assert.equal(postCount(80), 11);
});

test('fence and roofing are accepted trades, and booking links use their own sites', () => {
  const previous = process.env.BOOKING_BASE_URL;
  delete process.env.BOOKING_BASE_URL;
  try {
  assert.equal(isMode('fence'), true);
  assert.equal(isMode('roofing'), true);
  assert.equal(modeFromTradeLabel('fence'), 'fence');
  assert.equal(modeFromTradeLabel('Fence & Gate Pros'), 'fence');
  assert.equal(modeFromTradeLabel('Jet Fence & Gate'), 'fence');
  assert.equal(modeFromTradeLabel('Roofing'), 'roofing');
  assert.equal(tradeLockedByOrigin('https://jet-fence.onrender.com'), 'fence');
  assert.equal(tradeLockedByOrigin('https://jet-roofing.onrender.com'), 'roofing');
  assert.equal(tradeLockedByOrigin('https://jet-fence-pr-3.onrender.com'), 'fence');
  assert.equal(isAllowedPublicOrigin('https://jet-fence.onrender.com'), true);
  assert.equal(isAllowedPublicOrigin('https://jet-roofing.onrender.com'), true);
  assert.equal(isAllowedPublicOrigin('https://jet-electrical.onrender.com'), false);
  assert.equal(bookingBaseUrl('demo', 'fence'), 'https://jet-fence.onrender.com');
  assert.equal(bookingBaseUrl('demo', 'Roofing'), 'https://jet-roofing.onrender.com');
  assert.equal(bookingPageUrl('demo', 'Fence & Gate Pros', 'tok_fence'), 'https://jet-fence.onrender.com/book/tok_fence');
  assert.equal(bookingPageUrl('demo', 'roofing', 'tok_roof'), 'https://jet-roofing.onrender.com/book/tok_roof');
  assert.equal(businessNameFor('demo', 'fence'), 'Jet Fence & Gate');
  assert.equal(businessNameFor('demo', 'Roofing'), 'Jet Roofing');
  assert.equal(tradeHeadline('fence'), 'Jet Fence & Gate');
  } finally {
    if (previous) process.env.BOOKING_BASE_URL = previous;
  }
});

test('a fence overview stays on fences and gates', () => {
  const overview = deterministicOverview({
    trade: 'Fence & Gate Pros',
    mode: 'fence',
    customerName: 'Ada',
    equipment: '6 ft wood privacy',
    transcript: 'Customer: I want a wood privacy fence for the dogs, about 150 feet, with one walk gate.',
    intakeText: 'Fence material: Wood privacy',
    photoLabels: ['Fence line'],
  });
  const text = `${overview.headline} ${overview.problemSummary} ${overview.keyFindings.join(' ')} ${overview.recommendedAction}`;
  assert.match(text, /fence/i);
  assert.match(text, /Jet Fence & Gate/);
  assert.doesNotMatch(text, /dent|furnace|bumper|shingle/i);
});

test('jet-fence accepts fence and rejects another trade', async () => {
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(path: string, origin: string, body: unknown) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, origin: response.headers.get('access-control-allow-origin'), text };
  }

  try {
    const fenceOrigin = 'https://jet-fence.onrender.com';
    const own = await call('/api/briefs', fenceOrigin, { mode: 'fence', consentChoice: 'no' });
    assert.equal(own.origin, fenceOrigin);
    assert.doesNotMatch(own.text, /own trade/);

    const wrong = await call('/api/briefs', fenceOrigin, { mode: 'hvac', consentChoice: 'yes' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.text, /own trade/);

    const roof = await call('/api/briefs', 'https://jet-roofing.onrender.com', { mode: 'roofing', consentChoice: 'yes' });
    assert.equal(roof.origin, 'https://jet-roofing.onrender.com');
    assert.doesNotMatch(roof.text, /own trade/);

    const roofWrong = await call('/api/realtime/session', 'https://jet-roofing.onrender.com', { mode: 'fence' });
    assert.equal(roofWrong.status, 400);
    assert.match(roofWrong.text, /own trade/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
