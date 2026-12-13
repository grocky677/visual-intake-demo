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
  window: BookingWindowId;
  notes: string;
  bookedAt: string;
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
};

export type EstimateNotification = {
  type: 'quote_approved' | 'booking_confirmed';
  channel: 'email';
  at: string;
  to: string;
  result: string;
  subject: string;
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
  };
  availableWindows: { id: BookingWindowId; label: string; hours: string }[];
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
