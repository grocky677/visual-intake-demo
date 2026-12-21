import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOCK_SCENARIOS, runAllMockCalls, runMockCall } from '../shared/mockCall';

test('lightweight mock calls pass for every active trade, including HVAC basement and attic', () => {
  assert.deepEqual(
    MOCK_SCENARIOS.map((scenario) => scenario.id),
    ['hvac-basement', 'hvac-attic', 'roofing', 'plumbing', 'auto-body', 'appliance-repair', 'fence'],
  );
  const results = runAllMockCalls();
  for (const result of results) {
    assert.equal(result.ok, true, result.id + ': ' + result.failures.join('; '));
    assert.ok(result.questions >= 3 && result.questions <= 5, result.id);
  }
});

test('each mock call can be re-run independently', () => {
  for (const scenario of MOCK_SCENARIOS) {
    const result = runMockCall(scenario);
    assert.equal(result.ok, true, result.id + ': ' + result.failures.join('; '));
  }
});
