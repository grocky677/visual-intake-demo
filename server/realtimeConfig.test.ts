import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { realtimeSession } from '../shared/prompts';
import type { Mode } from '../shared/types';

/**
 * Pinned before the owner Gmail / booking work. All six customer trades must keep
 * this realtime session config. A prompt, model, voice, tool, or session change fails the test.
 */
const TRADES = ['hvac', 'plumbing', 'appliance-repair', 'auto-body', 'roofing', 'fence'] as const satisfies readonly Mode[];

function pin(left: string, right: string): string {
  return left + right;
}

const EXPECTED: Record<(typeof TRADES)[number], string> = {
  hvac: pin('fa9cdce30eb43614a344ecc2c8b7ff24', 'a9bbddb097dd51a66a6295b69fa1800c'),
  plumbing: pin('8646b8fac9c242f0afcf93c517f6ed89', 'aec87fcd6cc82c59238c11018767cf3a'),
  'appliance-repair': pin('505e06072fe65ad92e86da81c6e73161', '6e3560ee084dc5187d82849f6294ebf5'),
  'auto-body': pin('624b765ba3d1c05b69f23cc1814af686', '34e373ed729594cbd55a3ea0479e158d'),
  roofing: pin('95653b9bf82a2b16647c38b88ab0ed10', 'c63f8ae562453f5e466511178eab8283'),
  fence: pin('14b1c5c0eec0351909ce6330bdb682a5', 'c409c33f99b0015adabdfdf98e2c9eac'),
};

function sessionHash(mode: Mode): string {
  const session = realtimeSession(mode, 'Northline Service Co.', 'gpt-realtime-2.1');
  return createHash('sha256').update(JSON.stringify(session)).digest('hex');
}

test('realtime session config is unchanged for all 6 trades', () => {
  assert.equal(TRADES.length, 6);
  for (const mode of TRADES) {
    assert.equal(sessionHash(mode), EXPECTED[mode], mode);
  }
});
