export type BookingSlot = { start: number; label: string };

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The next few weekday mornings at 9:00 in the server's local time, matching the clock the customer sees. */
export function bookingSlots(now = Date.now(), count = 4): BookingSlot[] {
  const slots: BookingSlot[] = [];
  const cursor = new Date(now);
  cursor.setMinutes(0, 0, 0);
  cursor.setHours(9);
  if (cursor.getTime() <= now) cursor.setDate(cursor.getDate() + 1);
  while (slots.length < count) {
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) {
      const start = cursor.getTime();
      const label = `${DAY[day]} ${cursor.getMonth() + 1}/${cursor.getDate()} · 9:00–11:00`;
      slots.push({ start, label });
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return slots;
}

export function slotAllowed(start: number, now = Date.now()): boolean {
  if (!Number.isFinite(start)) return false;
  const max = now + 30 * 24 * 60 * 60 * 1000;
  return start > now - 60_000 && start < max;
}
