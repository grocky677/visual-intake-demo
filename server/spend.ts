import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** gpt-4.1-mini: $0.40 / 1M input tokens, $1.60 / 1M output tokens. Stored in nano-dollars. */
const INPUT_NANOS_PER_TOKEN = 400;
const OUTPUT_NANOS_PER_TOKEN = 1_600;

let spendDb: DatabaseSync | null = null;

export type SpendView = {
  capNanos: number;
  spentNanos: number;
  remainingNanos: number;
  warn: boolean;
  spentCents: number;
  capCents: number;
  day: string;
};

function dataDir(): string {
  return process.env.DATA_DIR || path.join(process.cwd(), 'data');
}

function database(): DatabaseSync {
  if (spendDb) return spendDb;
  fs.mkdirSync(dataDir(), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir(), 'visual-intake.sqlite'), { timeout: 3000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS openai_spend (
      day TEXT PRIMARY KEY,
      nanos INTEGER NOT NULL
    );
  `);
  spendDb = db;
  return db;
}

export function closeSpendDb(): void {
  spendDb?.close();
  spendDb = null;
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

export function spendView(now = new Date()): SpendView {
  const capNanos = quoteCapNanos();
  const day = utcDay(now);
  const row = database().prepare('SELECT nanos FROM openai_spend WHERE day = ?').get(day) as { nanos: number } | undefined;
  const spentNanos = row?.nanos ?? 0;
  const remainingNanos = Math.max(0, capNanos - spentNanos);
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

export function recordSpendNanos(nanos: number, now = new Date()): SpendView {
  const amount = Number.isFinite(nanos) ? Math.max(0, Math.trunc(nanos)) : 0;
  const day = utcDay(now);
  database()
    .prepare(
      `INSERT INTO openai_spend (day, nanos) VALUES (?, ?)
       ON CONFLICT(day) DO UPDATE SET nanos = nanos + excluded.nanos`,
    )
    .run(day, amount);
  return spendView(now);
}

/** Hard stop once today's recorded spend has reached the cap. */
export function quotingBudgetOpen(now = new Date()): boolean {
  return spendView(now).remainingNanos > 0;
}
