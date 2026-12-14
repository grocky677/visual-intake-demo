import { useEffect, useState, type FormEvent } from 'react';
import { apiUrl } from '../lib/endpoint';
import { WEEKDAY_KEYS, type WeekHours } from '../../shared/schedule';

type GmailStatus = { status: 'not_connected' | 'connected' | 'needs_attention'; address: string; attention: string };
type Schedule = {
  timezone: string;
  slotMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
  hours: WeekHours;
  blackouts: string[];
  quoteFollowups: boolean;
  appointmentReminders: boolean;
  requireBookingApproval?: boolean;
};
type Visit = {
  estimateId: string;
  customerName: string;
  email: string;
  status: string;
  date: string;
  window: string;
  timeLabel: string;
};
type Slot = { start: number; end: number; label: string; day: string };

const DAY_LABEL: Record<(typeof WEEKDAY_KEYS)[number], string> = {
  sun: 'Sunday',
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
};

async function readJson<T>(response: Response): Promise<T & { error?: string }> {
  return (await response.json().catch(() => ({}))) as T & { error?: string };
}

export function OwnerSettings() {
  const [gmail, setGmail] = useState<GmailStatus>({ status: 'not_connected', address: '', attention: '' });
  const [address, setAddress] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [blackouts, setBlackouts] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch(apiUrl('/api/settings/office')).then(async (response) => {
      if (!response.ok) return;
      const body = await readJson<{ gmail: GmailStatus; schedule: Schedule }>(response);
      if (body.gmail) {
        setGmail(body.gmail);
        setAddress(body.gmail.address || '');
      }
      if (body.schedule) {
        setSchedule(body.schedule);
        setBlackouts(body.schedule.blackouts.join('\n'));
      }
    });
  }, []);

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNote('');
    const response = await fetch(apiUrl('/api/settings/gmail'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gmail: address, appPassword }),
    });
    const body = await readJson<{ gmail: GmailStatus }>(response);
    setBusy(false);
    if (!response.ok) {
      setError(body.error || 'Could not connect Gmail.');
      return;
    }
    setAppPassword('');
    if (body.gmail) setGmail(body.gmail);
    setNote('Test email sent. Gmail is connected.');
  }

  async function disconnect() {
    setBusy(true);
    setError('');
    const response = await fetch(apiUrl('/api/settings/gmail/disconnect'), { method: 'POST' });
    const body = await readJson<{ gmail: GmailStatus }>(response);
    setBusy(false);
    if (!response.ok) {
      setError(body.error || 'Could not disconnect Gmail.');
      return;
    }
    if (body.gmail) setGmail(body.gmail);
    setNote('Gmail disconnected.');
  }

  async function saveHours(event: FormEvent) {
    event.preventDefault();
    if (!schedule) return;
    setBusy(true);
    setError('');
    setNote('');
    const response = await fetch(apiUrl('/api/settings/office'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...schedule,
        blackouts: blackouts.split(/\n+/).map((line) => line.trim()).filter(Boolean),
      }),
    });
    const body = await readJson<{ schedule: Schedule }>(response);
    setBusy(false);
    if (!response.ok) {
      setError(body.error || 'Could not save hours.');
      return;
    }
    if (body.schedule) {
      setSchedule(body.schedule);
      setBlackouts(body.schedule.blackouts.join('\n'));
    }
    setNote('Hours saved.');
  }

  const statusLine = gmail.status === 'connected'
    ? `Connected as ${gmail.address}`
    : gmail.status === 'needs_attention'
      ? `Connected as ${gmail.address}. Gmail needs attention.`
      : 'Not connected';

  return (
    <section className="entry-card" data-testid="owner-settings">
      <h2 className="serif">Connect your Gmail</h2>
      <p className="fine" data-testid="gmail-status">{statusLine}</p>
      {gmail.attention && <p className="error-banner">{gmail.attention}</p>}
      <p className="fine">
        Customer email sends from your Gmail. Create an app password in your Google account.
        {' '}
        <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">2-Step Verification is required</a>.
        {' '}
        Paste the 16-character password. Spaces are removed automatically.
      </p>
      <form onSubmit={(event) => void connect(event)}>
        <label className="field">
          <span>Gmail address</span>
          <input type="email" autoComplete="off" value={address} onChange={(event) => setAddress(event.target.value)} required />
        </label>
        <label className="field">
          <span>Gmail app password</span>
          <input type="password" autoComplete="new-password" value={appPassword} onChange={(event) => setAppPassword(event.target.value)} required />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>Send test email</button>
      </form>
      {gmail.status !== 'not_connected' && (
        <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void disconnect()}>Disconnect</button>
      )}
      {schedule && (
        <form onSubmit={(event) => void saveHours(event)}>
          <h2 className="serif">Hours and follow-ups</h2>
          {WEEKDAY_KEYS.map((key) => {
            const day = schedule.hours[key];
            return (
              <div className="field" key={key}>
                <span>{DAY_LABEL[key]}</span>
                <label className="fine">
                  <input
                    type="checkbox"
                    checked={day !== null}
                    onChange={(event) => {
                      setSchedule({
                        ...schedule,
                        hours: { ...schedule.hours, [key]: event.target.checked ? { open: '08:00', close: '17:00' } : null },
                      });
                    }}
                  />
                  {' '}Open
                </label>
                {day && (
                  <span className="fine">
                    <input type="time" value={day.open} onChange={(event) => setSchedule({ ...schedule, hours: { ...schedule.hours, [key]: { ...day, open: event.target.value } } })} />
                    {' '}to{' '}
                    <input type="time" value={day.close} onChange={(event) => setSchedule({ ...schedule, hours: { ...schedule.hours, [key]: { ...day, close: event.target.value } } })} />
                  </span>
                )}
              </div>
            );
          })}
          <label className="field">
            <span>Slot length (minutes)</span>
            <input type="number" min={15} max={240} value={schedule.slotMinutes} onChange={(event) => setSchedule({ ...schedule, slotMinutes: Number(event.target.value) })} />
          </label>
          <label className="field">
            <span>Buffer between visits (minutes)</span>
            <input type="number" min={0} max={180} value={schedule.bufferMinutes} onChange={(event) => setSchedule({ ...schedule, bufferMinutes: Number(event.target.value) })} />
          </label>
          <label className="field">
            <span>How far ahead customers can book (days)</span>
            <input type="number" min={1} max={90} value={schedule.horizonDays} onChange={(event) => setSchedule({ ...schedule, horizonDays: Number(event.target.value) })} />
          </label>
          <label className="field">
            <span>Timezone</span>
            <input value={schedule.timezone} onChange={(event) => setSchedule({ ...schedule, timezone: event.target.value })} />
          </label>
          <label className="field">
            <span>Blackout dates</span>
            <textarea value={blackouts} onChange={(event) => setBlackouts(event.target.value)} placeholder="2026-12-25" />
          </label>
          <label className="fine">
            <input type="checkbox" checked={schedule.quoteFollowups} onChange={(event) => setSchedule({ ...schedule, quoteFollowups: event.target.checked })} />
            {' '}Email a quote reminder after 24 hours and again after 72 hours if they have not booked
          </label>
          <label className="fine">
            <input type="checkbox" checked={schedule.appointmentReminders} onChange={(event) => setSchedule({ ...schedule, appointmentReminders: event.target.checked })} />
            {' '}Email an appointment reminder about 24 hours before the visit
          </label>
          <label className="fine">
            <input type="checkbox" checked={schedule.requireBookingApproval !== false} onChange={(event) => setSchedule({ ...schedule, requireBookingApproval: event.target.checked })} />
            {' '}Require approval for bookings. Customers request a time, and you confirm it.
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>Save hours</button>
        </form>
      )}
      {error && <p className="error-banner">{error}</p>}
      {note && <p className="fine">{note}</p>}
    </section>
  );
}

export function OwnerCalendar() {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  async function load() {
    const [list, open] = await Promise.all([
      fetch(apiUrl('/api/settings/calendar')),
      fetch(apiUrl('/api/settings/calendar/slots')),
    ]);
    if (list.ok) {
      const body = await readJson<{ visits: Visit[] }>(list);
      setVisits(body.visits || []);
    }
    if (open.ok) {
      const body = await readJson<{ slots: Slot[] }>(open);
      setSlots(body.slots || []);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function cancel(id: string) {
    setError('');
    const response = await fetch(apiUrl(`/api/settings/calendar/${encodeURIComponent(id)}/cancel`), { method: 'POST' });
    const body = await readJson<{ visits: Visit[] }>(response);
    if (!response.ok) {
      setError(body.error || 'Could not cancel that visit.');
      return;
    }
    setVisits(body.visits || []);
  }

  async function reschedule(id: string) {
    setError('');
    const start = Number(picked[id]);
    if (!Number.isFinite(start)) {
      setError('Choose a new time.');
      return;
    }
    const response = await fetch(apiUrl(`/api/settings/calendar/${encodeURIComponent(id)}/reschedule`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start }),
    });
    const body = await readJson<{ visits: Visit[] }>(response);
    if (!response.ok) {
      setError(body.error || 'Could not reschedule that visit.');
      return;
    }
    setVisits(body.visits || []);
    void load();
  }

  return (
    <section className="entry-card" data-testid="owner-calendar">
      <h2 className="serif">Calendar</h2>
      {visits.length === 0 && <p className="fine">No visits yet.</p>}
      {visits.map((visit) => (
        <article key={visit.estimateId} className="fine">
          <p>
            <strong>{visit.customerName || 'Customer'}</strong>
            {' '}
            {visit.timeLabel || visit.date}
            {' '}
            {visit.window ? `(${visit.window})` : ''}
            {' '}
            · {visit.status}
          </p>
          {visit.status === 'booked' && (
            <p>
              <button className="btn btn-ghost" type="button" onClick={() => void cancel(visit.estimateId)}>Cancel visit</button>
              <select value={picked[visit.estimateId] || ''} onChange={(event) => setPicked({ ...picked, [visit.estimateId]: event.target.value })}>
                <option value="">New time</option>
                {slots.map((slot) => (
                  <option key={slot.start} value={String(slot.start)}>{slot.label}</option>
                ))}
              </select>
              <button className="btn btn-primary" type="button" onClick={() => void reschedule(visit.estimateId)}>Reschedule</button>
            </p>
          )}
        </article>
      ))}
      {error && <p className="error-banner">{error}</p>}
    </section>
  );
}
