import type { Express, Request, Response } from 'express';
import { publicWindows, type EstimateNotification, type PublicBookingView } from '../shared/booking';
import {
  bookingPageUrl,
  businessNameFor,
  customerFirstName,
  nextCustomerBooking,
  parseNotes,
  parseOptionalEmail,
  parseOptionalPhone,
  parseVisitDate,
  parseWindow,
} from './bookingLink';
import { applyPublicCors } from './cors';
import {
  findEstimateByBookingToken,
  saveCustomerBooking,
  type StoredEstimate,
} from './dashboardEstimates';
import { rateLimit } from './limit';
import { sendBookingEmail } from './quoteNotifications';

type Stored = StoredEstimate;

function headlineOf(row: Stored): string {
  return (row.issueTitle || row.overview?.headline || row.issueSummary || 'Your visit').slice(0, 200);
}

function publicView(row: Stored): PublicBookingView {
  const booking = row.booking;
  return {
    ok: true,
    businessName: businessNameFor(row.ownerId, row.trade),
    customerName: customerFirstName(row.customerName),
    headline: headlineOf(row),
    approvedAmount: row.total,
    status: row.status,
    booking: {
      status: booking?.status || 'pending',
      date: booking?.date || '',
      window: booking?.window || '',
      notes: booking?.notes || '',
    },
    availableWindows: publicWindows(),
  };
}

function limited(req: Request, res: Response): boolean {
  const hit = rateLimit(`booking:${req.ip || 'local'}`, 30, 60_000);
  if (hit.ok) return false;
  applyPublicCors(req, res);
  res.setHeader('Retry-After', String(hit.retryAfter));
  res.status(429).json({ ok: false, error: 'Too many booking attempts. Try again shortly.' });
  return true;
}

export function mountBookingRoutes(app: Express): void {
  app.get('/api/booking/:token', (req, res) => {
    if (limited(req, res)) return;
    const row = findEstimateByBookingToken(req.params.token);
    if (!row?.booking) {
      res.status(404).json({ ok: false, error: 'This booking link is not valid.' });
      return;
    }
    res.json(publicView(row));
  });

  app.post('/api/booking/:token', async (req, res) => {
    if (limited(req, res)) return;
    const row = findEstimateByBookingToken(req.params.token);
    if (!row?.booking) {
      res.status(404).json({ ok: false, error: 'This booking link is not valid.' });
      return;
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const date = parseVisitDate(body.date);
    if (!date.ok) {
      res.status(400).json({ ok: false, error: date.error });
      return;
    }
    const arrival = parseWindow(body.window);
    if (!arrival.ok) {
      res.status(400).json({ ok: false, error: arrival.error });
      return;
    }
    const notes = parseNotes(body.notes);
    if (!notes.ok) {
      res.status(400).json({ ok: false, error: notes.error });
      return;
    }
    const email = parseOptionalEmail(body.email);
    if (!email.ok) {
      res.status(400).json({ ok: false, error: email.error });
      return;
    }
    const phone = parseOptionalPhone(body.phone);
    if (!phone.ok) {
      res.status(400).json({ ok: false, error: phone.error });
      return;
    }
    const booking = nextCustomerBooking(row.booking, { date: date.date, window: arrival.window, notes: notes.notes });
    const businessName = businessNameFor(row.ownerId, row.trade);
    const url = bookingPageUrl(row.ownerId, row.trade, booking.token);
    const to = row.email || email.email;
    let mailed: { result: string; subject: string } = { result: 'skipped', subject: '' };
    try {
      mailed = await sendBookingEmail({
        to,
        businessName,
        customerName: customerFirstName(row.customerName),
        approvedAmount: row.total,
        equipment: row.equipment,
        headline: row.issueTitle,
        summary: row.issueSummary,
        bookingUrl: url,
        date: booking.date,
        window: booking.window,
        notes: booking.notes,
      });
    } catch {
      mailed = { result: 'error', subject: '' };
    }
    const notification: EstimateNotification = {
      type: 'booking_confirmed',
      channel: 'email',
      at: new Date().toISOString(),
      to,
      result: mailed.result,
      subject: mailed.subject,
    };
    const saved = saveCustomerBooking(row.id, booking, { email: email.email, phone: phone.phone }, notification);
    if (!saved) {
      res.status(404).json({ ok: false, error: 'This booking link is not valid.' });
      return;
    }
    res.json(publicView(saved));
  });
}
