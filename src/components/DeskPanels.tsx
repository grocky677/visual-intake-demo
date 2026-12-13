import { useEffect, useMemo, useState } from 'react';
import { priceQuote, type QuoteLineInput, type RateCard } from '../../shared/pricing';
import { MODES } from '../../shared/modes';
import { isMode, type Mode } from '../../shared/types';
import { apiUrl } from '../lib/endpoint';

type Draft = {
  trade: Mode;
  version: number;
  catalogVersion: string;
  diagnosticFeeCents: number;
  hourlyLaborCents: number;
  afterHoursCents: number;
  taxRateBps: number;
  partsMarkupBps: number;
  creditDiagnosticFee: boolean;
  minQuoteCents: number;
  maxQuoteCents: number;
  items: { code: string; name: string; kind: 'diagnostic' | 'labor' | 'part' | 'fee'; unitLowCents: number; unitHighCents: number; taxable: boolean; active: boolean }[];
  warnings?: { field: string; message: string }[];
};

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

function cents(value: string): number {
  const match = /^(\d{0,6})(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match) return 0;
  return Number(match[1] || '0') * 100 + Number((match[2] || '').padEnd(2, '0'));
}

export function PricebookPanel() {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState('');
  const [wizard, setWizard] = useState(false);
  const [csv, setCsv] = useState('');
  const [diff, setDiff] = useState('');

  async function load(trade?: string) {
    const response = await fetch(apiUrl(`/api/pricebook${trade ? `?trade=${trade}` : ''}`));
    if (response.ok) setDraft((await response.json()) as Draft);
  }

  useEffect(() => {
    void load();
  }, []);

  const preview = useMemo(() => {
    if (!draft) return null;
    const card: RateCard = {
      niche: draft.trade,
      label: MODES[draft.trade].label,
      diagnosticFeeCents: draft.diagnosticFeeCents,
      hourlyLaborCents: draft.hourlyLaborCents,
      afterHoursCents: draft.afterHoursCents,
      taxRateBps: draft.taxRateBps,
      partsMarkupBps: draft.partsMarkupBps,
      creditDiagnosticFee: draft.creditDiagnosticFee,
      parts: Object.fromEntries(draft.items.filter((item) => item.active && item.kind === 'part').map((item) => [item.code, { name: item.name, lowCents: item.unitLowCents, highCents: item.unitHighCents }])),
      maxQuoteCents: draft.maxQuoteCents,
    };
    const sample: QuoteLineInput[] = [
      { id: 'diag', code: 'DIAG', description: 'Diagnostic visit', kind: 'diagnostic', scenario: 'base', qtyHundredths: 100, taxable: false, creditsTowardRepair: true, notes: '', priceSource: 'card' },
      { id: 'labor', code: 'LABOR', description: 'Sample labor', kind: 'labor', scenario: 'base', qtyHundredths: 150, taxable: true, creditsTowardRepair: false, notes: '', priceSource: 'card' },
    ];
    const part = draft.items.find((item) => item.active && item.kind === 'part');
    if (part) {
      sample.push({ id: 'part', code: part.code, description: part.name, kind: 'part', scenario: 'base', qtyHundredths: 100, taxable: true, creditsTowardRepair: false, notes: '', priceSource: 'card' });
    }
    return priceQuote(sample, card);
  }, [draft]);

  if (!draft) return <p className="fine">Loading the pricebook…</p>;

  const save = async () => {
    const response = await fetch(apiUrl('/api/pricebook'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
    const body = (await response.json()) as { error?: string; version?: number; warnings?: { message: string }[] };
    setMessage(response.ok ? `Saved version ${body.version}. ${(body.warnings || []).map((item) => item.message).join(' ')}` : body.error || 'Could not save.');
    if (response.ok) void load(draft.trade);
  };

  return (
    <section className="entry-card" data-testid="pricebook-editor">
      <div className="row">
        <h2 className="serif">Pricebook</h2>
        <button type="button" className="btn btn-ghost" onClick={() => setWizard((value) => !value)}>{wizard ? 'Close wizard' : '6-question wizard'}</button>
      </div>
      <p className="fine">Dollars here. The server stores integer cents. Catalog {draft.catalogVersion} · v{draft.version}. Owner must review before go-live.</p>
      <label className="field">
        <span>Trade</span>
        <select value={draft.trade} onChange={(event) => isMode(event.target.value) && void load(event.target.value)}>
          {Object.values(MODES).map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
        </select>
      </label>
      {wizard && (
        <Wizard
          onDraft={(next) => setDraft({ ...draft, ...next, items: next.items.length ? next.items : draft.items })}
        />
      )}
      <div className="filters">
        <Money label="Trip / diagnostic ($)" value={draft.diagnosticFeeCents} onChange={(value) => setDraft({ ...draft, diagnosticFeeCents: value })} />
        <Money label="Hourly labor ($)" value={draft.hourlyLaborCents} onChange={(value) => setDraft({ ...draft, hourlyLaborCents: value })} />
        <Money label="After hours ($)" value={draft.afterHoursCents} onChange={(value) => setDraft({ ...draft, afterHoursCents: value })} />
        <Money label="Parts markup (%)" value={draft.partsMarkupBps} scale={100} onChange={(value) => setDraft({ ...draft, partsMarkupBps: value })} />
        <Money label="Tax (%)" value={draft.taxRateBps} scale={100} onChange={(value) => setDraft({ ...draft, taxRateBps: value })} />
        <Money label="Min quote ($)" value={draft.minQuoteCents} onChange={(value) => setDraft({ ...draft, minQuoteCents: value })} />
        <Money label="Max quote ($)" value={draft.maxQuoteCents} onChange={(value) => setDraft({ ...draft, maxQuoteCents: value })} />
      </div>
      <table className="jobs">
        <thead><tr><th>Code</th><th>Name</th><th>Low $</th><th>High $</th><th></th></tr></thead>
        <tbody>
          {draft.items.map((item, index) => (
            <tr key={item.code}>
              <td>{item.code}</td>
              <td><input value={item.name} onChange={(event) => {
                const items = draft.items.slice();
                items[index] = { ...item, name: event.target.value };
                setDraft({ ...draft, items });
              }} /></td>
              <td><input value={dollars(item.unitLowCents)} onChange={(event) => {
                const items = draft.items.slice();
                items[index] = { ...item, unitLowCents: cents(event.target.value) };
                setDraft({ ...draft, items });
              }} /></td>
              <td><input value={dollars(item.unitHighCents)} onChange={(event) => {
                const items = draft.items.slice();
                items[index] = { ...item, unitHighCents: cents(event.target.value) };
                setDraft({ ...draft, items });
              }} /></td>
              <td><button type="button" className="btn btn-ghost" onClick={() => {
                const items = draft.items.slice();
                items[index] = { ...item, active: !item.active };
                setDraft({ ...draft, items });
              }}>{item.active ? 'Disable' : 'Enable'}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn btn-ghost" onClick={() => setDraft({ ...draft, items: [...draft.items, { code: 'NEW-ITEM', name: 'New item', kind: 'part', unitLowCents: 0, unitHighCents: 0, taxable: true, active: true }] })}>Add line</button>
      {preview && (
        <p data-testid="sample-quote">
          Sample quote {dollars(preview.grandLowCents)} – {dollars(preview.grandHighCents)}
          {(draft.maxQuoteCents > 0 && preview.grandHighCents > draft.maxQuoteCents) ? ' · Over your own maximum' : ''}
        </p>
      )}
      {(draft.warnings || []).map((warning) => <p key={warning.field} className="fine">{warning.message}</p>)}
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Save pricebook</button>
        <a className="btn btn-ghost" href={apiUrl(`/api/pricebook/csv?trade=${draft.trade}`)}>Download CSV</a>
        <a className="btn btn-ghost" href={apiUrl(`/api/pricebook/csv?trade=${draft.trade}&template=1`)}>Template</a>
      </div>
      <label className="field">
        <span>CSV import (dry-run until you commit)</span>
        <textarea rows={4} value={csv} onChange={(event) => setCsv(event.target.value)} />
      </label>
      <button type="button" className="btn btn-ghost" onClick={() => void fetch(apiUrl('/api/pricebook/csv'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv, trade: draft.trade, commit: false }) }).then(async (response) => setDiff(JSON.stringify(await response.json())))}>Dry-run diff</button>
      {diff && <pre className="fine">{diff}</pre>}
      {message && <p className="fine">{message}</p>}
    </section>
  );
}

function Money({ label, value, onChange, scale = 1 }: { label: string; value: number; onChange: (value: number) => void; scale?: number }) {
  const shown = scale === 100 ? (value / 100).toFixed(2) : dollars(value);
  return (
    <label className="field">
      <span>{label}</span>
      <input value={shown} onChange={(event) => onChange(scale === 100 ? Math.round(Number(event.target.value || '0') * 100) : cents(event.target.value))} />
    </label>
  );
}

function Wizard({ onDraft }: { onDraft: (draft: Draft) => void }) {
  const [hourly, setHourly] = useState('135.00');
  const [trip, setTrip] = useState('89.00');
  const [markup, setMarkup] = useState('25');
  const [tax, setTax] = useState('8');
  const [min, setMin] = useState('0');
  const [max, setMax] = useState('0');
  const [services, setServices] = useState('Capacitor, 45');
  return (
    <div data-testid="pricing-wizard">
      <p className="fine">Hourly rate, trip fee, markup, tax, min/max quote, and top services (name, price).</p>
      <div className="filters">
        <label className="field"><span>Hourly rate</span><input value={hourly} onChange={(event) => setHourly(event.target.value)} /></label>
        <label className="field"><span>Trip fee</span><input value={trip} onChange={(event) => setTrip(event.target.value)} /></label>
        <label className="field"><span>Markup %</span><input value={markup} onChange={(event) => setMarkup(event.target.value)} /></label>
        <label className="field"><span>Tax %</span><input value={tax} onChange={(event) => setTax(event.target.value)} /></label>
        <label className="field"><span>Min quote</span><input value={min} onChange={(event) => setMin(event.target.value)} /></label>
        <label className="field"><span>Max quote</span><input value={max} onChange={(event) => setMax(event.target.value)} /></label>
      </div>
      <label className="field"><span>Top services</span><textarea value={services} onChange={(event) => setServices(event.target.value)} /></label>
      <button type="button" className="btn btn-ghost" onClick={() => void fetch(apiUrl('/api/pricebook/wizard'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hourlyDollars: hourly,
          tripDollars: trip,
          markupPercent: markup,
          taxPercent: tax,
          minDollars: min,
          maxDollars: max,
          services: services.split('\n').map((line) => {
            const [name, price] = line.split(',');
            return { name: (name || '').trim(), dollars: (price || '').trim() };
          }),
        }),
      }).then(async (response) => {
        const body = (await response.json()) as { draft: Draft };
        onDraft(body.draft);
      })}>Build draft</button>
    </div>
  );
}

const PLATFORMS = ['WordPress', 'Wix', 'Squarespace', 'Shopify', 'GoDaddy', 'Webflow', 'Custom HTML'];

export function EmbedPanel({ slug }: { slug: string }) {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const script = `<script src="${origin}/widget.js" data-business="${slug}" async></script>`;
  const iframe = `<iframe src="${origin}/b/${slug}" title="Start a video quote" style="width:100%;max-width:420px;height:740px;border:0;border-radius:16px" allow="camera; microphone; autoplay; display-capture" allowfullscreen></iframe>`;
  const link = `${origin}/b/${slug}`;
  const [installed, setInstalled] = useState('Not detected yet');
  const [widget, setWidget] = useState({ position: 'right', label: 'Start Live Video Quote', spanishEnabled: false, hours: { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' } });

  useEffect(() => {
    void fetch(apiUrl('/api/settings/profile')).then(async (response) => {
      if (!response.ok) return;
      const body = (await response.json()) as { lastWidgetPingAt?: number | null; lastWidgetOrigin?: string; widget?: typeof widget };
      if (body.widget) setWidget(body.widget);
      if (body.lastWidgetPingAt) setInstalled(`Installed: last seen ${new Date(body.lastWidgetPingAt).toLocaleString()} on ${body.lastWidgetOrigin || 'an unknown site'}`);
    });
  }, []);

  async function saveWidget() {
    await fetch(apiUrl('/api/settings/profile'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ widget }) });
  }

  return (
    <section className="entry-card" data-testid="embed-kit">
      <h2 className="serif">Embed kit</h2>
      <p data-testid="install-checker" className="fine">{installed}</p>
      <p className="fine">1-line script</p>
      <pre data-testid="embed-snippet">{script}</pre>
      <p className="fine">Fallback A — iframe</p>
      <pre>{iframe}</pre>
      <p className="fine">Fallback B — direct link</p>
      <p><a href={link}>{link}</a></p>
      <p className="fine">Fallback C — QR</p>
      <img alt="QR code for the call page" src={apiUrl(`/api/public/tenants/${slug}/qr.svg`)} width={160} height={160} />
      <div className="filters">
        {PLATFORMS.map((name) => (
          <article key={name} className="kpi"><span className="kicker">{name}</span><strong className="fine">Paste the script in the footer or a custom HTML block.</strong></article>
        ))}
      </div>
      <label className="field"><span>Button label</span><input value={widget.label} onChange={(event) => setWidget({ ...widget, label: event.target.value })} /></label>
      <label className="field">
        <span>Position</span>
        <select value={widget.position} onChange={(event) => setWidget({ ...widget, position: event.target.value === 'left' ? 'left' : 'right' })}>
          <option value="right">Right</option>
          <option value="left">Left</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={widget.spanishEnabled} onChange={(event) => setWidget({ ...widget, spanishEnabled: event.target.checked })} /> Spanish label</label>
      <label className="field"><span>Hours</span><input value={`${widget.hours.start}–${widget.hours.end}`} onChange={(event) => {
        const [start, end] = event.target.value.split('–');
        setWidget({ ...widget, hours: { ...widget.hours, start: start || widget.hours.start, end: end || widget.hours.end } });
      }} /></label>
      <button type="button" className="btn btn-primary" onClick={() => void saveWidget()}>Save widget</button>
    </section>
  );
}

export function UsagePanel() {
  const [body, setBody] = useState<{ calls?: number; minutes?: number; spentCents?: number; capCents?: number; storageBytes?: number } | null>(null);
  useEffect(() => {
    void fetch(apiUrl('/api/usage')).then(async (response) => {
      if (response.ok) setBody(await response.json());
    });
  }, []);
  if (!body) return <p className="fine">Loading usage…</p>;
  return (
    <section className="kpi-grid" data-testid="usage-panel">
      <article className="kpi"><span className="kicker">Calls</span><strong>{body.calls}</strong></article>
      <article className="kpi"><span className="kicker">Minutes today</span><strong>{body.minutes}</strong></article>
      <article className="kpi"><span className="kicker">OpenAI cost</span><strong>${((body.spentCents || 0) / 100).toFixed(2)} / ${((body.capCents || 0) / 100).toFixed(2)}</strong></article>
      <article className="kpi"><span className="kicker">Stored media</span><strong>{Math.round((body.storageBytes || 0) / 1024)} KB</strong></article>
    </section>
  );
}
