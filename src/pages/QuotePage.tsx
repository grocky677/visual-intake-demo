import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { bookQuote, getPublicQuote } from '../api';
import { Shell } from '../components/Shell';
import { formatWhen } from '../format';
import { formatRange } from '../../shared/pricing';
import type { PublicQuote } from '../../shared/publicQuote';

export function QuotePage() {
  const params = useParams();
  const token = params.token || '';
  const [quote, setQuote] = useState<PublicQuote | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'Your estimate · Visual Intake';
    if (!token) return;
    void getPublicQuote(token)
      .then(setQuote)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'This quote link is not valid.'));
  }, [token]);

  async function choose(start: number) {
    setBusy(true);
    setError('');
    try {
      setQuote(await bookQuote(token, start));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that window.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <main className="page">
        <section className="done-card quote-page">
          <p className="kicker">Your estimate</p>
          {!quote && !error && <p>Loading…</p>}
          {error && <p className="error-banner">{error}</p>}
          {quote && (
            <>
              <h1 className="serif">{quote.businessName}</h1>
              <p className="lede">{quote.headline}</p>
              {!quote.approved && <p>The shop is still reviewing this estimate. You will be able to book once it is approved.</p>}
              {quote.approved && quote.customer && (
                <>
                  <p>{quote.customer.greeting}</p>
                  <p>{quote.customer.whatWeSaw}</p>
                  <p className="quote-range">{formatRange(quote.lowCents ?? 0, quote.highCents ?? 0)}</p>
                  <p className="fine">A range, not a single price. The technician confirms it on site. Catalog {quote.catalogVersion || 'on file'}.</p>
                  {quote.disclaimer && <p className="note" data-testid="quote-disclaimer">{quote.disclaimer}</p>}
                  {quote.scheduledAt ? (
                    <p data-testid="booked-window">You are booked for {formatWhen(quote.scheduledAt)}.</p>
                  ) : (
                    <div className="slot-list">
                      <h2 className="serif">Choose an arrival window</h2>
                      {quote.slots.map((slot) => (
                        <button key={slot.start} type="button" className="btn btn-ghost" disabled={busy} onClick={() => void choose(slot.start)}>
                          {slot.label}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </main>
    </Shell>
  );
}
