/** Customer visit windows. Hours are local to the shop. */
export const BOOKING_WINDOWS = [
  { id: 'morning', label: 'Morning', hours: '8–12' },
  { id: 'afternoon', label: 'Afternoon', hours: '12–4' },
  { id: 'evening', label: 'Evening', hours: '4–7' },
] as const;

export type BookingWindowId = (typeof BOOKING_WINDOWS)[number]['id'];

export type BookingStatus = 'pending' | 'requested' | 'proposed' | 'booked' | 'cancelled';

/** Owner's suggested time while a visit is `proposed`. */
export type BookingProposal = {
  startAt: string;
  endAt: string;
  note: string;
  proposedAt: string;
};

export type BookingHistoryEntry = {
  date: string;
  window: BookingWindowId | '';
  notes: string;
  bookedAt: string;
  startAt?: string;
  endAt?: string;
};

/** Stored on an estimate. `url` is added only on owner API responses. */
export type EstimateBooking = {
  token: string;
  status: BookingStatus;
  createdAt: string;
  date: string;
  window: '' | BookingWindowId;
  notes: string;
  bookedAt: string | null;
  cancelledAt: string | null;
  history: BookingHistoryEntry[];
  /** Exact visit start, when the customer picked a slot or a legacy window was given a clock time. */
  startAt?: string | null;
  endAt?: string | null;
  icsUid?: string;
  icsSequence?: number;
  /** When the customer asked for a time and the owner has not decided yet. */
  requestedAt?: string | null;
  /** When the owner approved, declined, or the hold expired. */
  decidedAt?: string | null;
  /** When the visit became booked and the confirmation invite was sent. */
  approvedAt?: string | null;
  /** Previous approved start when the customer asked to move a booked visit. */
  previousStartAt?: string | null;
  proposal?: BookingProposal | null;
};

export type NoticeChannelStatus = 'sent' | 'skipped' | 'not_configured' | 'failed';

export type NoticeChannel = {
  to: string;
  status: NoticeChannelStatus;
  providerId?: string;
  error?: string;
};

/**
 * One customer notice on an estimate. email and sms each carry their own status and providerId.
 * channel/to/result mirror the email channel for older readers.
 */
export type EstimateNotification = {
  id: string;
  type: 'quote_approved' | 'booking_confirmed' | 'inspection_invite';
  event: 'quote_approved' | 'booking_confirmed' | 'inspection_invite';
  at: string;
  sentAt: string;
  businessName: string;
  subject: string;
  message: string;
  email: NoticeChannel;
  sms: NoticeChannel;
  channel: 'email';
  to: string;
  result: 'sent' | 'skipped' | 'error';
  bookingUrl?: string;
};

export type PublicBookingProposal = {
  startAt: string;
  endAt: string;
  note: string;
  timeLabel: string;
};

export type PublicBookingView = {
  ok: true;
  businessName: string;
  customerName: string;
  headline: string;
  approvedAmount: number;
  status: string;
  /** When true, picking a time holds it until the owner approves. */
  requiresApproval: boolean;
  booking: {
    status: BookingStatus;
    date: string;
    window: string;
    notes: string;
    startAt?: string;
    endAt?: string;
    timeLabel?: string;
    /** Set while a booked visit is waiting on the shop to confirm a new time. */
    previousStartAt?: string;
    proposal?: PublicBookingProposal;
  };
  availableWindows: { id: BookingWindowId; label: string; hours: string }[];
  slots?: { start: number; end: number; label: string; day: string }[];
  horizonDays?: number;
};

export function isBookingWindow(value: string): value is BookingWindowId {
  return BOOKING_WINDOWS.some((item) => item.id === value);
}

export function bookingWindowLabel(id: string): string {
  const found = BOOKING_WINDOWS.find((item) => item.id === id);
  if (!found) return '';
  return `${found.label} (${found.hours.replace('–', '-')})`;
}

export function publicWindows(): PublicBookingView['availableWindows'] {
  return BOOKING_WINDOWS.map((item) => ({ id: item.id, label: item.label, hours: item.hours }));
}
