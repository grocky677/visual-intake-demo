import { randomUUID } from 'node:crypto';
import { ensureOwnerTables } from './ownerTables';

export class SlotTaken extends Error {
  constructor() {
    super('That time was just taken.');
    this.name = 'SlotTaken';
  }
}

export async function releaseEstimate(estimateId: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run(`UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE estimate_id = ? AND status = 'booked'`, [
    new Date().toISOString(),
    estimateId,
  ]);
}

/**
 * Holds one exact start for an owner. The unique index rejects a second booked row
 * with the same start, and the transaction rejects any overlapping blocked range.
 */
export async function holdSlot(input: {
  ownerId: string;
  estimateId: string;
  startMs: number;
  endMs: number;
  blockedEndMs: number;
  uid: string;
  sequence: number;
}): Promise<void> {
  const db = await ensureOwnerTables();
  await db.transaction(async (tx) => {
    if (tx.kind === 'postgres') {
      await tx.run('SELECT pg_advisory_xact_lock(hashtext(?))', [input.ownerId]);
    }
    await tx.run(`UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE estimate_id = ? AND status = 'booked'`, [
      new Date().toISOString(),
      input.estimateId,
    ]);
    const clash = await tx.get<{ id: string }>(
      `SELECT id FROM appointments WHERE owner_id = ? AND status = 'booked' AND start_ms < ? AND blocked_end_ms > ?`,
      [input.ownerId, input.blockedEndMs, input.startMs],
    );
    if (clash) throw new SlotTaken();
    await tx.run(
      `INSERT INTO appointments (
        id, owner_id, estimate_id, start_ms, end_ms, blocked_end_ms, status, ics_uid, ics_sequence, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
      [
        randomUUID(),
        input.ownerId,
        input.estimateId,
        input.startMs,
        input.endMs,
        input.blockedEndMs,
        input.uid,
        input.sequence,
        new Date().toISOString(),
      ],
    );
  });
}
