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
  hvac: pin('888a2903ef56482c01c25aff6413db01', '4b0ea3266c6018470923a779220c4f0b'),
  plumbing: pin('d04ad3475a97c9517a6766220f8cf3ae', '017d0c22d1fb61217928e488eb1a2047'),
  'appliance-repair': pin('67c0146cb8db7e7b4b9bc1907959f7a7', '980a1c07b55c8b0e1b7398a0569053f6'),
  'auto-body': pin('4456a22c77152d358ff57c3272239bce', 'bbe0bb6ef42014dd10f053887771a093'),
  roofing: pin('4d4db632b954a42ffd702031a2cf59e4', '72dd74ef3cbe3fb59a8e17e6fe280b5a'),
  fence: pin('ff9342e9a3711abc4a32302133e512ca', 'cbefb0ee4daae3befc1dfd1d2089c8e8'),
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
