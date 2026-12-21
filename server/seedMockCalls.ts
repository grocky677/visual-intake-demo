import { MOCK_SCENARIOS, runMockCall, type MockScenario } from '../shared/mockCall';
import { intakePairs } from '../shared/intake';
import { platformOwnerEmail } from '../shared/platformOwner';
import { accountByEmail } from './ownerRegistry';
import { saveDashboardEstimate } from './dashboardEstimates';

const TRADE_LABEL: Record<MockScenario['mode'], string> = {
  hvac: 'HVAC',
  plumbing: 'Plumbing',
  roofing: 'Roofing',
  'auto-body': 'Auto Body',
  electrical: 'Electrical',
  'appliance-repair': 'Appliance Repair',
  fence: 'Fence & Gate Pros',
};

export type SeededMockCall = {
  id: string;
  trade: string;
  issueTitle: string;
  issueSummary: string;
  transcript: string;
  equipment: string;
};

function transcriptOf(scenario: MockScenario): string {
  return scenario.turns.map((turn) => (turn.role === 'assistant' ? 'Assistant: ' : 'Homeowner: ') + turn.text).join('\n');
}

function summaryOf(scenario: MockScenario): string {
  const homeowner = scenario.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);
  return homeowner.slice(0, 3).join(' ');
}

export function mockCallEstimateBody(scenario: MockScenario, ownerId: string): Record<string, unknown> {
  const result = runMockCall(scenario);
  if (!result.ok) throw new Error(scenario.id + ' mock call failed: ' + result.failures.join('; '));
  const pairs = intakePairs(scenario.mode, scenario.intake);
  const extracted = pairs.map(([label, answer]) => label + ': ' + answer).join('; ');
  const trade = TRADE_LABEL[scenario.mode];
  const title = scenario.id === 'hvac-attic'
    ? 'HVAC attic / upstairs mock call'
    : scenario.id === 'hvac-basement'
      ? 'HVAC basement mock call'
      : trade + ' mock call';
  return {
    id: 'mock-' + scenario.id,
    sessionId: 'mock-' + scenario.id,
    intakeId: 'mock-' + scenario.id,
    ownerId,
    trade,
    customerName: 'Mock ' + title,
    customerEmail: '',
    phone: '',
    equipment: extracted || scenario.intake?.problem || trade,
    issueTitle: title,
    issueSummary: summaryOf(scenario),
    urgency: 'STANDARD',
    transcript: transcriptOf(scenario),
    scopeOfWork: pairs.map(([label, answer]) => label + ': ' + answer),
    ownerNote: 'Mock test call. Trade tag: ' + trade + '. Extracted job info: ' + (extracted || 'none') + '.',
    status: 'pending_approval',
  };
}

export function seedMockCalls(email = platformOwnerEmail()): { ownerId: string; email: string; calls: SeededMockCall[] } {
  const account = accountByEmail(email);
  if (!account) {
    throw new Error('No owner login is configured for ' + email + '. Add that account before seeding mock calls.');
  }
  const calls: SeededMockCall[] = [];
  for (const scenario of MOCK_SCENARIOS) {
    const body = mockCallEstimateBody(scenario, account.ownerId);
    const saved = saveDashboardEstimate(body, { silent: true });
    calls.push({
      id: saved.estimate.id,
      trade: saved.estimate.trade,
      issueTitle: saved.estimate.issueTitle,
      issueSummary: saved.estimate.issueSummary,
      transcript: saved.estimate.transcript,
      equipment: saved.estimate.equipment,
    });
  }
  return { ownerId: account.ownerId, email: account.email, calls };
}
