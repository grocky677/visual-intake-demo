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
  hvac: pin('42fdac0d245c4fe327239731e02340b4', 'b185ba3afbe84a502e86641db549479d'),
  plumbing: pin('348388aebc7e6a9fb07262ebf139e074', '5cd1ee789aed0d1a56b0974d286bd15e'),
  'appliance-repair': pin('9f53dc881e56e07af721a9726ab8c1e9', 'fca0f4b5efb340a6fd5e9618ed62d5a9'),
  'auto-body': pin('b5bbc12c6d9d047198fca8d0690b4845', '614ad8718d6cbc9ece67ef91e685b79e'),
  roofing: pin('655c24f6e86af2f4a942e85ed6349425', 'cfa663a890dd51a4efccfcd0fafd0922'),
  fence: pin('5920ceb664934de554a6fa71acb950ef', '5fca61940b9ca20022a0537654576fbc'),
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
