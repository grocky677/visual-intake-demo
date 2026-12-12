import { DEMO_TENANT_ID } from '../shared/tenant';
import { openDatabase } from './db';
import { closeDatabase } from './db';

/** Rough realtime reservation so a live session counts against the daily cap. $0.06 per reserved minute. */
export const REALTIME_NANOS_PER_MINUTE = 60_000_000;

/** gpt-4.1-mini: $0.40 / 1M input tokens, $1.60 / 1M output tokens. Stored in nano-dollars. */
const INPUT_NANOS_PER_TOKEN = 400;
const OUTPUT_NANOS_PER_TOKEN = 1_600;

export type SpendView = {
  capNanos: number;
  spentNanos: number;
  remainingNanos: number;
  warn: boolean;
  spentCents: number;
  capCents: number;
  day: string;
};

export async function closeSpendDb(): Promise<void> {
  await closeDatabase();
}

export function quoteCapNanos(): number {
  const raw = process.env.DAILY_OPENAI_CAP_USD ?? '5.00';
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 5_000_000_000;
  return Math.round(parsed * 1_000_000_000);
}

export function modelCostNanos(promptTokens: number, completionTokens: number): number {
  const prompt = Number.isFinite(promptTokens) ? Math.max(0, Math.trunc(promptTokens)) : 0;
  const completion = Number.isFinite(completionTokens) ? Math.max(0, Math.trunc(completionTokens)) : 0;
  return prompt * INPUT_NANOS_PER_TOKEN + completion * OUTPUT_NANOS_PER_TOKEN;
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export async function spendView(now = new Date(), tenantId = DEMO_TENANT_ID): Promise<SpendView> {
  const day = utcDay(now);
  const db = await openDatabase();
  const row = await db.get<{ nanos: number }>('SELECT nanos FROM openai_spend WHERE tenant_id = ? AND day = ?', [tenantId, day]);
  const spentNanos = Number(row?.nanos ?? 0);
  const globalRow = await db.get<{ nanos: number }>('SELECT COALESCE(SUM(nanos), 0) AS nanos FROM openai_spend WHERE day = ?', [day]);
  const globalSpent = Number(globalRow?.nanos ?? 0);
  const capRow = await db.get<{ daily_cap_cents: number }>('SELECT daily_cap_cents FROM tenants WHERE id = ?', [tenantId]);
  const tenantCap = Math.max(0, Number(capRow?.daily_cap_cents ?? 500)) * 10_000_000;
  const globalCap = quoteCapNanos();
  const capNanos = Math.min(tenantCap, globalCap);
  const remainingNanos = Math.min(Math.max(0, tenantCap - spentNanos), Math.max(0, globalCap - globalSpent));
  return {
    capNanos,
    spentNanos,
    remainingNanos,
    warn: capNanos > 0 && spentNanos * 5 >= capNanos * 4,
    spentCents: Math.round(spentNanos / 10_000_000),
    capCents: Math.round(capNanos / 10_000_000),
    day,
  };
}

export async function recordSpendNanos(nanos: number, now = new Date(), tenantId = DEMO_TENANT_ID, calls = 0, minutes = 0): Promise<SpendView> {
  const amount = Number.isFinite(nanos) ? Math.max(0, Math.trunc(nanos)) : 0;
  const callCount = Number.isFinite(calls) ? Math.max(0, Math.trunc(calls)) : 0;
  const callMinutes = Number.isFinite(minutes) ? Math.max(0, Math.trunc(minutes)) : 0;
  const day = utcDay(now);
  const db = await openDatabase();
  await db.run(
    `INSERT INTO openai_spend (tenant_id, day, nanos, call_count, call_minutes) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id, day) DO UPDATE SET
       nanos = openai_spend.nanos + excluded.nanos,
       call_count = openai_spend.call_count + excluded.call_count,
       call_minutes = openai_spend.call_minutes + excluded.call_minutes`,
    [tenantId, day, amount, callCount, callMinutes],
  );
  return spendView(now, tenantId);
}

/** Hard stop once today's recorded spend has reached the tenant cap or the global kill switch. */
export async function quotingBudgetOpen(now = new Date(), tenantId = DEMO_TENANT_ID): Promise<boolean> {
  const view = await spendView(now, tenantId);
  return view.remainingNanos > 0;
}
