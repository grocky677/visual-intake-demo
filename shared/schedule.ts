/** Shop hours and exact visit slots. Wall times are interpreted in the shop timezone. */

export type DayHours = { open: string; close: string } | null;

export type WeekHours = {
  sun: DayHours;
  mon: DayHours;
  tue: DayHours;
  wed: DayHours;
  thu: DayHours;
  fri: DayHours;
  sat: DayHours;
};

export type BusyRange = { start: number; end: number };

export type OpenSlot = {
  start: number;
  end: number;
  label: string;
  day: string;
};

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

export const DEFAULT_TIMEZONE = 'America/New_York';
export const DEFAULT_SLOT_MINUTES = 60;
export const DEFAULT_BUFFER_MINUTES = 0;
export const DEFAULT_HORIZON_DAYS = 30;

export const DEFAULT_WEEK_HOURS: WeekHours = {
  sun: null,
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: { open: '08:00', close: '17:00' },
  thu: { open: '08:00', close: '17:00' },
  fri: { open: '08:00', close: '17:00' },
  sat: null,
};

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidTimeZone(zone: string): boolean {
  const name = zone.trim();
  if (!name || name.length > 64) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: name }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isClock(value: string): boolean {
  return CLOCK.test(value);
}

export function parseWeekHours(value: unknown): WeekHours | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hours = {} as WeekHours;
  for (const key of WEEKDAY_KEYS) {
    const raw = record[key];
    if (raw === null || raw === false || raw === '') {
      hours[key] = null;
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const day = raw as Record<string, unknown>;
    const open = typeof day.open === 'string' ? day.open : '';
    const close = typeof day.close === 'string' ? day.close : '';
    if (!isClock(open) || !isClock(close) || open >= close) return null;
    hours[key] = { open, close };
  }
  return hours;
}

export function parseBlackouts(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !isRealDay(item)) return null;
    if (!out.includes(item)) out.push(item);
    if (out.length > 366) return null;
  }
  return out.sort();
}

export function isRealDay(iso: string): boolean {
  const match = DAY.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, date));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date;
}

type Wall = { year: number; month: number; date: number; hour: number; minute: number; second: number; day: string; time: string };

function wallParts(utcMs: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  const year = Number(pick('year'));
  const month = Number(pick('month'));
  const date = Number(pick('day'));
  let hour = Number(pick('hour'));
  if (hour === 24) hour = 0;
  const minute = Number(pick('minute'));
  const second = Number(pick('second'));
  const day = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { year, month, date, hour, minute, second, day, time };
}

function zoneOffset(utcMs: number, timeZone: string): number {
  const wall = wallParts(utcMs, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.date, wall.hour, wall.minute, wall.second);
  return asUtc - utcMs;
}

/** Convert a shop-local calendar day and HH:MM into a UTC epoch. */
export function zonedWallTime(day: string, time: string, timeZone: string): number {
  const match = DAY.exec(day);
  const clock = CLOCK.exec(time);
  if (!match || !clock || !isValidTimeZone(timeZone)) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  const guess = Date.UTC(year, month - 1, date, hour, minute, 0);
  const first = zoneOffset(guess, timeZone);
  let utc = guess - first;
  const second = zoneOffset(utc, timeZone);
  if (second !== first) utc = guess - second;
  return utc;
}

export function dayInZone(utcMs: number, timeZone: string): string {
  return wallParts(utcMs, timeZone).day;
}

export function addDays(day: string, count: number): string {
  const match = DAY.exec(day);
  if (!match) return day;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  utc.setUTCDate(utc.getUTCDate() + count);
  return utc.toISOString().slice(0, 10);
}

export function weekdayKey(day: string, timeZone: string): WeekdayKey {
  const noon = zonedWallTime(day, '12:00', timeZone);
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(noon));
  const index = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
  return WEEKDAY_KEYS[index >= 0 ? index : 0];
}

function overlaps(start: number, end: number, busy: BusyRange): boolean {
  return start < busy.end && end > busy.start;
}

export function slotLabel(start: number, end: number, timeZone: string): string {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(start));
  const from = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(start));
  const to = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(end));
  return `${date} · ${from}–${to}`;
}

export function openSlots(input: {
  now: number;
  timeZone: string;
  hours: WeekHours;
  slotMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
  blackouts: string[];
  busy?: BusyRange[];
}): OpenSlot[] {
  const zone = isValidTimeZone(input.timeZone) ? input.timeZone : DEFAULT_TIMEZONE;
  const slotMinutes = clampInt(input.slotMinutes, 15, 240, DEFAULT_SLOT_MINUTES);
  const bufferMinutes = clampInt(input.bufferMinutes, 0, 180, DEFAULT_BUFFER_MINUTES);
  const horizon = clampInt(input.horizonDays, 1, 90, DEFAULT_HORIZON_DAYS);
  const blackouts = new Set(input.blackouts);
  const busy = input.busy || [];
  const slotMs = slotMinutes * 60_000;
  const stepMs = (slotMinutes + bufferMinutes) * 60_000;
  const today = dayInZone(input.now, zone);
  const slots: OpenSlot[] = [];
  for (let offset = 0; offset <= horizon; offset += 1) {
    const day = addDays(today, offset);
    if (blackouts.has(day)) continue;
    const hours = input.hours[weekdayKey(day, zone)];
    if (!hours) continue;
    const open = zonedWallTime(day, hours.open, zone);
    const close = zonedWallTime(day, hours.close, zone);
    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= open) continue;
    for (let start = open; start + slotMs <= close; start += stepMs) {
      const end = start + slotMs;
      const blockedEnd = start + stepMs;
      if (start <= input.now) continue;
      if (busy.some((range) => overlaps(start, blockedEnd, range))) continue;
      slots.push({ start, end, day, label: slotLabel(start, end, zone) });
      if (slots.length >= 400) return slots;
    }
  }
  return slots;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isInteger(value)) return fallback;
  if (value < min || value > max) return fallback;
  return value;
}

const WINDOW_RANGE: Record<string, [string, string]> = {
  morning: ['08:00', '12:00'],
  afternoon: ['12:00', '16:00'],
  evening: ['16:00', '19:00'],
};

/** Legacy arrival windows map onto the same shop clock so older visits still have a start and end. */
export function windowRange(day: string, windowId: string, timeZone: string): { start: number; end: number } | null {
  const bounds = WINDOW_RANGE[windowId];
  if (!bounds || !isRealDay(day)) return null;
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const start = zonedWallTime(day, bounds[0], zone);
  const end = zonedWallTime(day, bounds[1], zone);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}
