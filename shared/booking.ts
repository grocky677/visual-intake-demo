/** Customer visit windows. Hours are local to the shop. */
export const BOOKING_WINDOWS = [
  { id: 'morning', label: 'Morning', hours: '8–12' },
  { id: 'afternoon', label: 'Afternoon', hours: '12–4' },
  { id: 'evening', label: 'Evening', hours: '4–7' },
] as const;

export type BookingWindowId = (typeof BOOKING_WINDOWS)[number]['id'];

export type BookingStatus = 'pending' | 'booked' | 'cancelled';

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
  type: 'quote_approved' | 'booking_confirmed';
  event: 'quote_approved' | 'booking_confirmed';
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

export type PublicBookingView = {
  ok: true;
  businessName: string;
  customerName: string;
  headline: string;
  approvedAmount: number;
  status: string;
  booking: {
    status: BookingStatus;
    date: string;
    window: string;
    notes: string;
    startAt?: string;
    endAt?: string;
    timeLabel?: string;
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
