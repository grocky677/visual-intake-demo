import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { bookingWindowLabel, type PublicBookingView } from '../../shared/booking';
import { apiUrl } from '../lib/endpoint';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'invalid'; message: string }
  | { kind: 'ready'; data: PublicBookingView };

function localIso(offsetDays: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatDay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
}

function money(amount: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(amount);
}

async function readBooking(token: string): Promise<PublicBookingView> {
  const response = await fetch(apiUrl(`/api/booking/${encodeURIComponent(token)}`));
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error || 'This booking link is not valid.');
  return body as PublicBookingView;
}

/** Customer scheduling. This route never opens the camera or the intake call. */
export function BookPage() {
  const params = useParams();
  const token = params.token || '';
  const minDate = useMemo(() => localIso(0), []);
  const maxDate = useMemo(() => localIso(60), []);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [date, setDate] = useState('');
  const [start, setStart] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [textConsent, setTextConsent] = useState(false);
  const [recordingConsent, setRecordingConsent] = useState(false);

  useEffect(() => {
    document.title = 'Book your visit · Jet';
    if (!token) {
      setState({ kind: 'invalid', message: 'This booking link is not valid.' });
      return;
    }
    let cancel = false;
    setState({ kind: 'loading' });
    void readBooking(token)
      .then((data) => {
        if (cancel) return;
        const firstDay = data.slots?.find((slot) => slot.day >= localIso(0))?.day || data.booking.date || '';
        setDate(data.booking.date || firstDay);
        setStart(null);
        setNotes(data.booking.notes || '');
        setEditing(data.booking.status !== 'booked');
        setState({ kind: 'ready', data });
        document.title = `Book your visit · ${data.businessName}`;
      })
      .catch((error: unknown) => {
        if (cancel) return;
        setState({ kind: 'invalid', message: error instanceof Error ? error.message : 'This booking link is not valid.' });
      });
    return () => {
      cancel = true;
    };
  }, [token]);

  async function confirm() {
    if (start === null) {
      setFormError('Choose an open time.');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const response = await fetch(apiUrl(`/api/booking/${encodeURIComponent(token)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start, notes }),
      });
      const body = await response.json().catch(() => ({})) as PublicBookingView & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Could not save that visit.');
      setDate(body.booking.date || date);
      setStart(null);
      setNotes(body.booking.notes || '');
      setEditing(false);
      setState({ kind: 'ready', data: body });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save that visit.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="visit">
      <header className="visit-bar">
        <p className="visit-brand">Jet</p>
      </header>
      <section className="visit-card" data-testid="booking-page">
        {state.kind === 'loading' && <p className="fine">Loading your visit…</p>}
        {state.kind === 'invalid' && (
          <>
            <p className="kicker">Booking link</p>
            <h1 className="serif">We could not open this link</h1>
            <p className="lede">{state.message} Check the address in your email, or contact the shop and they can send a new one.</p>
          </>
        )}
        {state.kind === 'ready' && (
          <>
            <p className="kicker">{state.data.customerName ? `Hello ${state.data.customerName}` : 'Your visit'}</p>
            <h1 className="serif">{state.data.businessName}</h1>
            <p className="lede">{state.data.headline}</p>
            <p className="visit-amount">{money(state.data.approvedAmount)}</p>
            <p className="fine">Approved amount</p>
            {state.data.booking.status === 'booked' && !editing ? (
              <div className="visit-done" data-testid="booking-confirmed">
                <h2 className="serif">You're booked</h2>
                {state.data.booking.window ? (
                  <>
                    <p className="visit-when">{formatDay(state.data.booking.date)}</p>
                    <p>{bookingWindowLabel(state.data.booking.window)}</p>
                  </>
                ) : (
                  <p className="visit-when">{state.data.booking.timeLabel || formatDay(state.data.booking.date)}</p>
                )}
                {state.data.booking.notes && <p className="fine">{state.data.booking.notes}</p>}
                <button type="button" className="visit-submit" onClick={() => setEditing(true)}>
                  Reschedule
                </button>
              </div>
            ) : (
              <form
                className="visit-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void confirm();
                }}
              >
                {state.data.booking.status === 'cancelled' && <p className="fine">This visit was cancelled. Pick a new time.</p>}
                {state.data.booking.status === 'booked' && <p className="fine">Choose a new time. Your current visit stays until you confirm.</p>}
                <label className="visit-field">
                  <span>Date</span>
                  <input
                    type="date"
                    name="date"
                    required
                    min={minDate}
                    max={state.data.slots?.length ? state.data.slots[state.data.slots.length - 1].day : maxDate}
                    value={date}
                    onChange={(event) => {
                      setDate(event.target.value);
                      setStart(null);
                    }}
                  />
                </label>
                <div className="slot-list" data-testid="open-slots">
                  <p>Open times</p>
                  {(state.data.slots || []).filter((slot) => slot.day === date).length === 0 && <p className="fine">No open times that day.</p>}
                  {(state.data.slots || []).filter((slot) => slot.day === date).map((slot) => (
                    <button
                      key={slot.start}
                      type="button"
                      className={start === slot.start ? 'visit-window on' : 'visit-window'}
                      data-testid="open-slot"
                      onClick={() => setStart(slot.start)}
                    >
                      {slot.label}
                    </button>
                  ))}
                </div>
                <label className="visit-field">
                  <span>Notes <span className="fine">(optional)</span></span>
                  <textarea
                    name="notes"
                    maxLength={500}
                    rows={3}
                    value={notes}
                    placeholder="Gate code, parking, or anything the technician should know"
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </label>
                <label className="visit-check">
                  <input type="checkbox" checked={textConsent} onChange={(event) => setTextConsent(event.target.checked)} />
                  <span>Text me about my estimate. Msg &amp; data rates may apply. Reply STOP to opt out.</span>
                </label>
                <label className="visit-check">
                  <input type="checkbox" checked={recordingConsent} onChange={(event) => setRecordingConsent(event.target.checked)} />
                  <span>I agree to a recorded AI assistant preparing this estimate.</span>
                </label>
                <p className="fine">
                  <a href="https://noblezu-landing.onrender.com/privacy-policy.html">Privacy</a>
                  {' · '}
                  <a href="https://noblezu-landing.onrender.com/terms.html">Terms</a>
                </p>
                {formError && <p className="error-banner" role="alert">{formError}</p>}
                <button type="submit" className="visit-submit" disabled={busy || start === null}>
                  {busy ? 'Saving…' : state.data.booking.status === 'booked' ? 'Update visit' : 'Confirm'}
                </button>
              </form>
            )}
          </>
        )}
      </section>
      <p className="visit-foot">Sent with Jet</p>
    </main>
  );
}
