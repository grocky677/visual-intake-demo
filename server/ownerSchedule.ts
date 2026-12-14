import {
  DEFAULT_BUFFER_MINUTES,
  DEFAULT_HORIZON_DAYS,
  DEFAULT_SLOT_MINUTES,
  DEFAULT_TIMEZONE,
  DEFAULT_WEEK_HOURS,
  openSlots,
  parseBlackouts,
  parseWeekHours,
  windowRange,
  type BusyRange,
  type OpenSlot,
  type WeekHours,
} from '../shared/schedule';
import { findEstimate, isInactiveEstimate, listOwnerEstimates } from './dashboardEstimates';
import { ensureOwnerTables } from './ownerTables';

export type OwnerSchedule = {
  timezone: string;
  slotMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
  hours: WeekHours;
  blackouts: string[];
  quoteFollowups: boolean;
  appointmentReminders: boolean;
  /** Customer picks are held until the owner approves. Off keeps instant booking. */
  requireBookingApproval: boolean;
};

type ScheduleRow = {
  timezone: string;
  slot_minutes: number;
  buffer_minutes: number;
  horizon_days: number;
  hours_json: string;
  blackouts_json: string;
  quote_followups: number;
  appointment_reminders: number;
  require_approval?: number | null;
};

export function defaultSchedule(): OwnerSchedule {
  return {
    timezone: DEFAULT_TIMEZONE,
    slotMinutes: DEFAULT_SLOT_MINUTES,
    bufferMinutes: DEFAULT_BUFFER_MINUTES,
    horizonDays: DEFAULT_HORIZON_DAYS,
    hours: DEFAULT_WEEK_HOURS,
    blackouts: [],
    quoteFollowups: true,
    appointmentReminders: true,
    requireBookingApproval: true,
  };
}

function fromRow(row: ScheduleRow | undefined): OwnerSchedule {
  const base = defaultSchedule();
  if (!row) return base;
  let hours = base.hours;
  let blackouts = base.blackouts;
  try {
    const parsedHours = parseWeekHours(JSON.parse(row.hours_json));
    if (parsedHours) hours = parsedHours;
  } catch {
    /* keep the default week */
  }
  try {
    const parsedBlackouts = parseBlackouts(JSON.parse(row.blackouts_json));
    if (parsedBlackouts) blackouts = parsedBlackouts;
  } catch {
    /* keep an empty blackout list */
  }
  const timezone = typeof row.timezone === 'string' && row.timezone.trim() ? row.timezone.trim() : base.timezone;
  return {
    timezone,
    slotMinutes: Number(row.slot_minutes) || base.slotMinutes,
    bufferMinutes: Number(row.buffer_minutes) || 0,
    horizonDays: Number(row.horizon_days) || base.horizonDays,
    hours,
    blackouts,
    quoteFollowups: Number(row.quote_followups) !== 0,
    appointmentReminders: Number(row.appointment_reminders) !== 0,
    requireBookingApproval: row.require_approval == null ? true : Number(row.require_approval) !== 0,
  };
}

export async function loadSchedule(ownerId: string): Promise<OwnerSchedule> {
  const db = await ensureOwnerTables();
  const row = await db.get<ScheduleRow>(
    `SELECT timezone, slot_minutes, buffer_minutes, horizon_days, hours_json, blackouts_json, quote_followups, appointment_reminders, require_approval
     FROM owner_schedules WHERE owner_id = ?`,
    [ownerId],
  );
  return fromRow(row);
}

export async function saveSchedule(ownerId: string, body: unknown): Promise<{ ok: true; schedule: OwnerSchedule } | { ok: false; error: string }> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Settings must be an object.' };
  const record = body as Record<string, unknown>;
  const current = await loadSchedule(ownerId);
  const timezone = typeof record.timezone === 'string' ? record.timezone.trim() : current.timezone;
  if (!timezone || timezone.length > 64) return { ok: false, error: 'Enter a timezone such as America/New_York.' };
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
  } catch {
    return { ok: false, error: 'That timezone is not recognized.' };
  }
  const hours = record.hours === undefined ? current.hours : parseWeekHours(record.hours);
  if (!hours) return { ok: false, error: 'Set opening and closing times for each open day.' };
  const blackouts = record.blackouts === undefined ? current.blackouts : parseBlackouts(record.blackouts);
  if (!blackouts) return { ok: false, error: 'Blackout dates must be YYYY-MM-DD.' };
  const slotMinutes = record.slotMinutes === undefined ? current.slotMinutes : Number(record.slotMinutes);
  const bufferMinutes = record.bufferMinutes === undefined ? current.bufferMinutes : Number(record.bufferMinutes);
  const horizonDays = record.horizonDays === undefined ? current.horizonDays : Number(record.horizonDays);
  if (!Number.isInteger(slotMinutes) || slotMinutes < 15 || slotMinutes > 240) return { ok: false, error: 'Slot length must be between 15 and 240 minutes.' };
  if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 180) return { ok: false, error: 'Buffer must be between 0 and 180 minutes.' };
  if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 90) return { ok: false, error: 'Customers can book from 1 to 90 days ahead.' };
  const quoteFollowups = record.quoteFollowups === undefined ? current.quoteFollowups : record.quoteFollowups === true;
  const appointmentReminders = record.appointmentReminders === undefined ? current.appointmentReminders : record.appointmentReminders === true;
  const requireBookingApproval = record.requireBookingApproval === undefined ? current.requireBookingApproval : record.requireBookingApproval === true;
  const schedule: OwnerSchedule = { timezone, slotMinutes, bufferMinutes, horizonDays, hours, blackouts, quoteFollowups, appointmentReminders, requireBookingApproval };
  const db = await ensureOwnerTables();
  await db.run(
    `INSERT INTO owner_schedules (
      owner_id, timezone, slot_minutes, buffer_minutes, horizon_days, hours_json, blackouts_json, quote_followups, appointment_reminders, require_approval, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET
      timezone = excluded.timezone,
      slot_minutes = excluded.slot_minutes,
      buffer_minutes = excluded.buffer_minutes,
      horizon_days = excluded.horizon_days,
      hours_json = excluded.hours_json,
      blackouts_json = excluded.blackouts_json,
      quote_followups = excluded.quote_followups,
      appointment_reminders = excluded.appointment_reminders,
      require_approval = excluded.require_approval,
      updated_at = excluded.updated_at`,
    [
      ownerId,
      schedule.timezone,
      schedule.slotMinutes,
      schedule.bufferMinutes,
      schedule.horizonDays,
      JSON.stringify(schedule.hours),
      JSON.stringify(schedule.blackouts),
      schedule.quoteFollowups ? 1 : 0,
      schedule.appointmentReminders ? 1 : 0,
      schedule.requireBookingApproval ? 1 : 0,
      new Date().toISOString(),
    ],
  );
  return { ok: true, schedule };
}

type AppointmentRow = { start_ms: number; blocked_end_ms: number; estimate_id: string };

export async function busyRanges(ownerId: string, bufferMs: number, ignoreEstimateId = ''): Promise<BusyRange[]> {
  const db = await ensureOwnerTables();
  const zone = (await loadSchedule(ownerId)).timezone;
  const rows = await db.all<AppointmentRow>(
    `SELECT start_ms, blocked_end_ms, estimate_id FROM appointments WHERE owner_id = ? AND status IN ('booked', 'requested', 'proposed')`,
    [ownerId],
  );
  const ranges: BusyRange[] = [];
  const orphaned: string[] = [];
  for (const row of rows) {
    if (ignoreEstimateId && row.estimate_id === ignoreEstimateId) continue;
    // A deleted or archived lead no longer holds its time; free the hold so the slot reopens.
    const lead = row.estimate_id ? findEstimate(row.estimate_id) : undefined;
    if (lead && isInactiveEstimate(lead)) {
      orphaned.push(row.estimate_id);
      continue;
    }
    const start = Number(row.start_ms);
    const end = Number(row.blocked_end_ms);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) ranges.push({ start, end });
  }
  for (const estimateId of new Set(orphaned)) {
    await db.run(
      "UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE estimate_id = ? AND status IN ('booked', 'requested', 'proposed')",
      [new Date().toISOString(), estimateId],
    );
  }
  for (const estimate of listOwnerEstimates(ownerId)) {
    if (ignoreEstimateId && estimate.id === ignoreEstimateId) continue;
    const booking = estimate.booking;
    const held = booking?.status;
    if (!booking || (held !== 'booked' && held !== 'requested' && held !== 'proposed')) continue;
    const range = bookedRange(booking, bufferMs, zone);
    if (range) ranges.push(range);
  }
  return ranges;
}

function bookedRange(
  booking: { startAt?: string | null; endAt?: string | null; date: string; window: string },
  bufferMs: number,
  timeZone: string,
): BusyRange | null {
  const start = booking.startAt ? Date.parse(booking.startAt) : NaN;
  const end = booking.endAt ? Date.parse(booking.endAt) : NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) return { start, end: end + bufferMs };
  if (!booking.date || !booking.window) return null;
  const window = windowRange(booking.date, booking.window, timeZone);
  if (!window) return null;
  return { start: window.start, end: window.end };
}

export async function slotsForOwner(ownerId: string, options: { now?: number; ignoreEstimateId?: string } = {}): Promise<{ schedule: OwnerSchedule; slots: OpenSlot[] }> {
  const schedule = await loadSchedule(ownerId);
  const bufferMs = schedule.bufferMinutes * 60_000;
  const busy = await busyRanges(ownerId, bufferMs, options.ignoreEstimateId || '');
  const slots = openSlots({
    now: options.now ?? Date.now(),
    timeZone: schedule.timezone,
    hours: schedule.hours,
    slotMinutes: schedule.slotMinutes,
    bufferMinutes: schedule.bufferMinutes,
    horizonDays: schedule.horizonDays,
    blackouts: schedule.blackouts,
    busy,
  });
  return { schedule, slots };
}
