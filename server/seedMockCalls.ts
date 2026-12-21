import { MOCK_SCENARIOS, runMockCall, type MockScenario } from '../shared/mockCall';
import { intakePairs } from '../shared/intake';
import { platformOwnerEmail } from '../shared/platformOwner';
import { accountByEmail } from './ownerRegistry';
import { findEstimate, saveDashboardEstimate } from './dashboardEstimates';
import { ensureDashboardQuote } from './dashboardQuote';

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
  quoteLow: number | null;
  quoteHigh: number | null;
  total: number;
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

export async function seedMockCalls(email = platformOwnerEmail()): Promise<{ ownerId: string; email: string; calls: SeededMockCall[] }> {
  const account = accountByEmail(email);
  if (!account) {
    throw new Error('No owner login is configured for ' + email + '. Add that account before seeding mock calls.');
  }
  const calls: SeededMockCall[] = [];
  for (const scenario of MOCK_SCENARIOS) {
    const body = mockCallEstimateBody(scenario, account.ownerId);
    const saved = saveDashboardEstimate(body, { silent: true });
    const missingRange = !(typeof saved.estimate.quoteLow === 'number' && saved.estimate.quoteLow > 0 && typeof saved.estimate.quoteHigh === 'number' && saved.estimate.quoteHigh >= saved.estimate.quoteLow);
    const quoted = await ensureDashboardQuote(saved.estimate.id, {
      force: missingRange,
      businessName: account.ownerName,
    });
    const row = quoted || findEstimate(saved.estimate.id) || saved.estimate;
    calls.push({
      id: row.id,
      trade: row.trade,
      issueTitle: row.issueTitle,
      issueSummary: row.issueSummary,
      transcript: row.transcript,
      equipment: row.equipment,
      quoteLow: row.quoteLow ?? null,
      quoteHigh: row.quoteHigh ?? null,
      total: row.total,
    });
  }
  return { ownerId: account.ownerId, email: account.email, calls };
}
