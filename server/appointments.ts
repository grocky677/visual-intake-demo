import { randomUUID } from 'node:crypto';
import { ensureOwnerTables } from './ownerTables';

export class SlotTaken extends Error {
  constructor() {
    super('That time was just taken.');
    this.name = 'SlotTaken';
  }
}

export type HoldStatus = 'booked' | 'requested' | 'proposed';

const ACTIVE = `('booked', 'requested', 'proposed')`;

const chains = new Map<string, Promise<unknown>>();

/** One mutation at a time per estimate, so approve and accept cannot send two invites. */
export function lockEstimate<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(id) ?? Promise.resolve();
  const run = previous.then(task, task);
  chains.set(id, run.then(() => undefined, () => undefined));
  return run;
}

export async function releaseEstimate(estimateId: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run(
    `UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE estimate_id = ? AND status IN ${ACTIVE}`,
    [new Date().toISOString(), estimateId],
  );
}

/** Turns a requested or proposed hold into a booked visit without opening the slot. */
export async function promoteHold(estimateId: string, sequence: number): Promise<boolean> {
  const db = await ensureOwnerTables();
  const updated = await db.run(
    `UPDATE appointments SET status = 'booked', ics_sequence = ?, updated_at = ? WHERE estimate_id = ? AND status IN ('requested', 'proposed')`,
    [sequence, new Date().toISOString(), estimateId],
  );
  return updated.changes > 0;
}

/**
 * Holds one exact start for an owner. The unique index rejects a second active row
 * with the same start, and the transaction rejects any overlapping blocked range.
 * Requested and proposed rows hold the slot the same way booked rows do.
 */
export async function holdSlot(input: {
  ownerId: string;
  estimateId: string;
  startMs: number;
  endMs: number;
  blockedEndMs: number;
  uid: string;
  sequence: number;
  status?: HoldStatus;
}): Promise<void> {
  const status: HoldStatus = input.status === 'requested' || input.status === 'proposed' ? input.status : 'booked';
  const db = await ensureOwnerTables();
  await db.transaction(async (tx) => {
    if (tx.kind === 'postgres') {
      await tx.run('SELECT pg_advisory_xact_lock(hashtext(?))', [input.ownerId]);
    }
    await tx.run(
      `UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE estimate_id = ? AND status IN ${ACTIVE}`,
      [new Date().toISOString(), input.estimateId],
    );
    const clash = await tx.get<{ id: string }>(
      `SELECT id FROM appointments WHERE owner_id = ? AND status IN ${ACTIVE} AND start_ms < ? AND blocked_end_ms > ?`,
      [input.ownerId, input.blockedEndMs, input.startMs],
    );
    if (clash) throw new SlotTaken();
    await tx.run(
      `INSERT INTO appointments (
        id, owner_id, estimate_id, start_ms, end_ms, blocked_end_ms, status, ics_uid, ics_sequence, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        input.ownerId,
        input.estimateId,
        input.startMs,
        input.endMs,
        input.blockedEndMs,
        status,
        input.uid,
        input.sequence,
        new Date().toISOString(),
      ],
    );
  });
}
