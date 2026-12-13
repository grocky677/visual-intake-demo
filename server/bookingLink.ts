import { randomBytes } from 'node:crypto';
import {
  isBookingWindow,
  type BookingWindowId,
  type EstimateBooking,
} from '../shared/booking';
import { JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { modeFromTradeLabel } from './cors';
import { JAYVER_OWNER_NAME, JOHNPAUL_OWNER_NAME } from './dashboardAuth';

const OWNER_SITES: Record<string, string> = {
  [JAYVER_OWNER_ID]: 'https://jet-jayver-hvac.onrender.com',
  [JOHNPAUL_OWNER_ID]: 'https://jet-johnpaul-auto-body.onrender.com',
};

const TRADE_SITES: Record<string, string> = {
  hvac: 'https://jet-hvac.onrender.com',
  plumbing: 'https://jet-plumbing.onrender.com',
  'appliance-repair': 'https://jet-appliance-repair.onrender.com',
  'auto-body': 'https://jet-auto-body.onrender.com',
  roofing: 'https://jet-roofing.onrender.com',
  fence: 'https://jet-fence.onrender.com',
};

const DATE_ERROR = 'Choose a date between today and the next 60 days.';
const WINDOW_ERROR = 'Choose a morning, afternoon, or evening window.';
const NOTES_ERROR = 'Notes must be 500 characters or less.';

export function bookingTimeZone(): string {
  const zone = (process.env.BOOKING_TIMEZONE || 'America/New_York').trim();
  return zone || 'America/New_York';
}

export function isoDateInZone(time: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(time));
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    /* invalid time zone falls through */
  }
  return new Date(time).toISOString().slice(0, 10);
}

export function addIsoDays(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isRealIsoDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function newBookingToken(): string {
  return randomBytes(32).toString('base64url');
}

export function ensurePendingBooking(current: EstimateBooking | null, now = new Date().toISOString()): EstimateBooking {
  if (current?.token) return current;
  return {
    token: newBookingToken(),
    status: 'pending',
    createdAt: now,
    date: '',
    window: '',
    notes: '',
    bookedAt: null,
    cancelledAt: null,
    history: [],
  };
}

export function bookingBaseUrl(ownerId: string, trade: string): string {
  const envKey = `BOOKING_BASE_URL_${ownerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  const perOwner = process.env[envKey]?.trim();
  if (perOwner) return perOwner.replace(/\/$/, '');
  const shared = process.env.BOOKING_BASE_URL?.trim();
  if (shared) return shared.replace(/\/$/, '');
  if (OWNER_SITES[ownerId]) return OWNER_SITES[ownerId];
  const mode = modeFromTradeLabel(trade);
  if (mode && TRADE_SITES[mode]) return TRADE_SITES[mode];
  return 'https://jet-hvac.onrender.com';
}

export function bookingPageUrl(ownerId: string, trade: string, token: string): string {
  return `${bookingBaseUrl(ownerId, trade)}/book/${token}`;
}

export function businessNameFor(ownerId: string, trade: string): string {
  if (ownerId === JAYVER_OWNER_ID) return JAYVER_OWNER_NAME;
  if (ownerId === JOHNPAUL_OWNER_ID) return JOHNPAUL_OWNER_NAME;
  const mode = modeFromTradeLabel(trade);
  if (mode === 'hvac') return 'Jet Heating & Cooling';
  if (mode === 'plumbing') return 'Jet Plumbing';
  if (mode === 'appliance-repair') return 'Jet Appliance Repair';
  if (mode === 'auto-body') return 'Jet Auto Body';
  if (mode === 'roofing') return 'Jet Roofing';
  if (mode === 'electrical') return 'Jet Electrical';
  if (mode === 'fence') return 'Jet Fence & Gate';
  return 'Jet';
}

export function customerFirstName(name: string): string {
  const first = name.replace(/[\u0000-\u001F]/g, ' ').trim().split(/\s+/)[0] || '';
  return first.slice(0, 40);
}

export function formatVisitDate(iso: string): string {
  if (!isRealIsoDate(iso)) return iso;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function parseVisitDate(value: unknown, now = Date.now()): { ok: true; date: string } | { ok: false; error: string } {
  if (typeof value !== 'string' || !isRealIsoDate(value)) return { ok: false, error: DATE_ERROR };
  const today = isoDateInZone(now, bookingTimeZone());
  const last = addIsoDays(today, 60);
  if (value < today || value > last) return { ok: false, error: DATE_ERROR };
  return { ok: true, date: value };
}

export function parseWindow(value: unknown): { ok: true; window: BookingWindowId } | { ok: false; error: string } {
  if (typeof value !== 'string' || !isBookingWindow(value)) return { ok: false, error: WINDOW_ERROR };
  return { ok: true, window: value };
}

export function parseNotes(value: unknown): { ok: true; notes: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, notes: '' };
  if (typeof value !== 'string') return { ok: false, error: NOTES_ERROR };
  const cleaned = value.replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim();
  if (cleaned.length > 500) return { ok: false, error: NOTES_ERROR };
  return { ok: true, notes: cleaned };
}

export function parseOptionalEmail(value: unknown): { ok: true; email: string } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, email: '' };
  if (typeof value !== 'string') return { ok: false, error: 'Enter a valid email address.' };
  const email = value.trim();
  if (email.length > 160 || !/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(email)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }
  return { ok: true, email };
}

export function parseOptionalPhone(value: unknown): { ok: true; phone: string } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, phone: '' };
  if (typeof value !== 'string') return { ok: false, error: 'Enter a valid phone number.' };
  const phone = value.replace(/[^0-9+().\-\s]/g, '').trim().slice(0, 32);
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return { ok: false, error: 'Enter a valid phone number.' };
  return { ok: true, phone };
}

export function nextCustomerBooking(
  current: EstimateBooking,
  input: { date: string; window: BookingWindowId; notes: string },
  now = new Date().toISOString(),
): EstimateBooking {
  const history = current.status === 'booked' && current.date && current.window && current.bookedAt
    ? [...current.history, { date: current.date, window: current.window, notes: current.notes, bookedAt: current.bookedAt }].slice(-12)
    : current.history;
  return {
    ...current,
    status: 'booked',
    date: input.date,
    window: input.window,
    notes: input.notes,
    bookedAt: now,
    cancelledAt: null,
    history,
  };
}

export function reviseOwnerBooking(
  current: EstimateBooking | null,
  patch: unknown,
  now = new Date().toISOString(),
): { ok: true; booking: EstimateBooking; cancel: boolean; schedule: boolean } | { ok: false; error: string } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'Booking updates must be an object.' };
  }
  const record = patch as Record<string, unknown>;
  const wantsCancel = record.status === 'cancelled';
  const scheduling = record.date !== undefined || record.window !== undefined || record.status === 'booked';
  if (wantsCancel && scheduling) return { ok: false, error: 'Cancel the visit or set a new time.' };
  if (record.status !== undefined && record.status !== 'cancelled' && record.status !== 'booked' && record.status !== 'pending') {
    return { ok: false, error: 'Booking status must be booked, pending, or cancelled.' };
  }
  if (wantsCancel) {
    if (!current?.token) return { ok: false, error: 'There is no visit to cancel.' };
    return {
      ok: true,
      cancel: true,
      schedule: false,
      booking: { ...current, status: 'cancelled', cancelledAt: now },
    };
  }
  let booking = current?.token ? { ...current, history: current.history.slice() } : null;
  if (record.notes !== undefined) {
    const notes = parseNotes(record.notes);
    if (!notes.ok) return notes;
    if (!booking) booking = ensurePendingBooking(null, now);
    booking = { ...booking, notes: notes.notes };
  }
  if (!scheduling) {
    if (!booking) return { ok: false, error: 'There is no visit to update.' };
    return { ok: true, booking, cancel: false, schedule: false };
  }
  const date = record.date !== undefined ? parseVisitDate(record.date, Date.parse(now) || Date.now()) : booking?.date ? { ok: true as const, date: booking.date } : { ok: false as const, error: DATE_ERROR };
  if (!date.ok) return date;
  const window = record.window !== undefined ? parseWindow(record.window) : booking?.window ? { ok: true as const, window: booking.window } : { ok: false as const, error: WINDOW_ERROR };
  if (!window.ok) return window;
  if (!booking) booking = ensurePendingBooking(null, now);
  const changed = booking.status !== 'booked' || booking.date !== date.date || booking.window !== window.window;
  const history = booking.status === 'booked' && booking.date && booking.window && booking.bookedAt && (booking.date !== date.date || booking.window !== window.window)
    ? [...booking.history, { date: booking.date, window: booking.window, notes: booking.notes, bookedAt: booking.bookedAt }].slice(-12)
    : booking.history;
  return {
    ok: true,
    cancel: false,
    schedule: true,
    booking: {
      ...booking,
      status: 'booked',
      date: date.date,
      window: window.window,
      notes: booking.notes,
      bookedAt: changed ? now : booking.bookedAt,
      cancelledAt: null,
      history,
    },
  };
}
