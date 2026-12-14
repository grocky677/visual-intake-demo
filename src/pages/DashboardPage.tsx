import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { EmbedPanel, PricebookPanel, UsagePanel } from '../components/DeskPanels';
import { OwnerCalendar, OwnerSettings } from '../components/OwnerOffice';
import { getConfig, getCrmSummary, listBriefs, saveBusinessName, type CrmSummary } from '../api';
import { JobWorkspace } from '../components/JobWorkspace';
import { Shell } from '../components/Shell';
import { copyText, formatWhen } from '../format';
import { apiUrl } from '../lib/endpoint';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { STAGE_LABEL, STAGES, type CrmStage } from '../../shared/crm';
import { MODES } from '../../shared/modes';
import { formatRange, formatUsd } from '../../shared/pricing';
import { URGENCY_LABEL, type Mode, type Urgency, type VisualBrief } from '../../shared/types';

type Filters = { mode: '' | Mode; urgency: '' | Urgency; stage: '' | CrmStage };

const EMPTY_SUMMARY: CrmSummary = {
  total: 0,
  pendingApprovals: 0,
  pipelineLowCents: 0,
  pipelineHighCents: 0,
  wonLowCents: 0,
  wonHighCents: 0,
  wonCount: 0,
  conversionRate: 0,
  spend: { capNanos: 5_000_000_000, spentNanos: 0, remainingNanos: 5_000_000_000, warn: false, spentCents: 0, capCents: 500, day: '' },
};

export function DashboardPage() {
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);
  const [draftName, setDraftName] = useState(DEFAULT_BUSINESS_NAME);
  const [filters, setFilters] = useState<Filters>({ mode: '', urgency: '', stage: '' });
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [view, setView] = useState<'board' | 'table'>('board');
  const [briefs, setBriefs] = useState<VisualBrief[]>([]);
  const [summary, setSummary] = useState<CrmSummary>(EMPTY_SUMMARY);
  const [selected, setSelected] = useState<VisualBrief | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState('');
  const [tab, setTab] = useState<'jobs' | 'calendar' | 'pricebook' | 'embed' | 'usage' | 'settings'>('jobs');
  const [slug, setSlug] = useState('noblezu-demo');
  const [role, setRole] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    document.title = 'Owner desk · Visual Intake';
    void fetch(apiUrl('/api/auth/me')).then(async (response) => {
      if (!response.ok) {
        navigate('/login');
        return;
      }
      const body = (await response.json()) as { user?: { role?: string }; tenant?: { slug?: string; name?: string } };
      setRole(body.user?.role || '');
      if (body.tenant?.slug) setSlug(body.tenant.slug);
      if (body.tenant?.name) {
        setBusinessName(body.tenant.name);
        setDraftName(body.tenant.name);
      }
    });
    void getConfig()
      .then((config) => {
        setBusinessName(config.businessName);
        setDraftName(config.businessName);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    Promise.all([listBriefs({ ...filters, q }), getCrmSummary()])
      .then(([rows, totals]) => {
        if (cancel) return;
        setBriefs(rows);
        setSummary(totals);
        setSelected((current) => (current ? rows.find((row) => row.id === current.id) ?? current : null));
        setError('');
      })
      .catch((err: unknown) => {
        if (!cancel) setError(err instanceof Error ? err.message : 'Could not load jobs');
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [filters, q]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setSelected(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  async function onCopy(label: string, url: string) {
    const ok = await copyText(url);
    if (ok) {
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1600);
    }
  }

  async function onSaveName() {
    const config = await saveBusinessName(draftName);
    setBusinessName(config.businessName);
    setDraftName(config.businessName);
  }

  function onJob(next: VisualBrief) {
    setBriefs((prev) => prev.map((item) => (item.id === next.id ? next : item)));
    setSelected(next);
    void getCrmSummary().then(setSummary).catch(() => undefined);
  }

  const percent = Math.round(summary.conversionRate * 1000) / 10;

  return (
    <Shell action={<Link to="/">Customer links</Link>}>
      <main className="page desk">
        <header className="desk-head">
          <div>
            <p className="kicker">Owner desk</p>
            <h1 className="serif">{businessName}</h1>
          </div>
          <p className="fine">{loading ? 'Loading jobs…' : `${briefs.length} in this view`}</p>
        </header>
        <div className="tabs" role="tablist">
          {(['jobs', 'calendar', 'pricebook', 'embed', 'usage', 'settings'] as const).map((id) => (
            <button key={id} type="button" className="chip" aria-pressed={tab === id} onClick={() => setTab(id)}>
              {id === 'jobs' ? 'Jobs' : id === 'calendar' ? 'Calendar' : id === 'pricebook' ? 'Pricebook' : id === 'embed' ? 'Embed kit' : id === 'usage' ? 'Usage' : 'Settings'}
            </button>
          ))}
          {role === 'super_admin' && <Link className="btn btn-ghost" to="/admin">Add business</Link>}
        </div>
        {tab === 'calendar' && <OwnerCalendar />}
        {tab === 'pricebook' && <PricebookPanel />}
        {tab === 'embed' && <EmbedPanel slug={slug} />}
        {tab === 'usage' && <UsagePanel />}
        {tab === 'settings' && <OwnerSettings />}
        <div hidden={tab !== 'jobs'}>

        {summary.spend.warn && (
          <p className="spend-warn" role="status">
            Daily AI quoting spend is at {formatUsd(summary.spend.spentCents)} of {formatUsd(summary.spend.capCents)}. New quotes use the on-server rate card until tomorrow.
          </p>
        )}

        <section className="kpi-grid" aria-label="Pipeline">
          <article className="kpi">
            <span className="kicker">Leads</span>
            <strong>{summary.total}</strong>
          </article>
          <article className={summary.pendingApprovals ? 'kpi hot' : 'kpi'}>
            <span className="kicker">Pending boss approval</span>
            <strong>{summary.pendingApprovals}</strong>
          </article>
          <article className="kpi">
            <span className="kicker">Approved pipeline</span>
            <strong className="money">{formatRange(summary.pipelineLowCents, summary.pipelineHighCents)}</strong>
          </article>
          <article className="kpi">
            <span className="kicker">Won revenue</span>
            <strong className="money">{formatRange(summary.wonLowCents, summary.wonHighCents)}</strong>
          </article>
          <article className="kpi">
            <span className="kicker">Conversion</span>
            <strong>{percent}%</strong>
          </article>
          <article className="kpi">
            <span className="kicker">AI quoting today</span>
            <strong className="money">
              {formatUsd(summary.spend.spentCents)} / {formatUsd(summary.spend.capCents)}
            </strong>
          </article>
        </section>

        <div className="toolbar">
          <input className="search" value={query} placeholder="Search name, phone, address, issue" aria-label="Search jobs" onChange={(event) => setQuery(event.target.value)} />
          <div className="chips" role="group" aria-label="View">
            <button type="button" className="chip" aria-pressed={view === 'board'} onClick={() => setView('board')}>
              Board
            </button>
            <button type="button" className="chip" aria-pressed={view === 'table'} onClick={() => setView('table')}>
              Table
            </button>
          </div>
        </div>
        <div className="filters">
          <FilterGroup
            label="Niche"
            value={filters.mode}
            options={[
              ['', 'All'],
              ['hvac', 'HVAC'],
              ['auto-body', 'Auto Body'],
            ]}
            onChange={(mode) => setFilters((prev) => ({ ...prev, mode: mode as Filters['mode'] }))}
          />
          <FilterGroup
            label="Stage"
            value={filters.stage}
            options={[['', 'All'], ...STAGES.map((stage) => [stage, STAGE_LABEL[stage]] as [string, string])]}
            onChange={(stage) => setFilters((prev) => ({ ...prev, stage: stage as Filters['stage'] }))}
          />
          <FilterGroup
            label="Urgency"
            value={filters.urgency}
            options={[
              ['', 'All'],
              ['urgent', 'Urgent'],
              ['standard', 'Standard'],
              ['emergency', 'Emergency'],
            ]}
            onChange={(urgency) => setFilters((prev) => ({ ...prev, urgency: urgency as Filters['urgency'] }))}
          />
        </div>
        {error && <p className="error-banner">{error}</p>}

        {!loading && briefs.length === 0 && <p className="empty">Nothing matches these filters.</p>}

        {view === 'board' ? (
          <div className="board">
            {STAGES.map((stage) => {
              const cards = briefs.filter((brief) => brief.stage === stage);
              return (
                <section key={stage} className={stage === 'pending_approval' ? 'column pending' : 'column'} data-testid={stage === 'pending_approval' ? 'approval-queue' : undefined}>
                  <h3>
                    {STAGE_LABEL[stage]} · {cards.length}
                  </h3>
                  {cards.map((brief) => (
                    <JobCard key={brief.id} brief={brief} active={selected?.id === brief.id} onOpen={() => setSelected(brief)} />
                  ))}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="jobs">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Niche</th>
                  <th>Stage</th>
                  <th>Urgency</th>
                  <th>Estimate</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {briefs.map((brief) => (
                  <tr key={brief.id}>
                    <td>
                      <button type="button" className="linkish" data-testid="brief-card" onClick={() => setSelected(brief)}>
                        <strong>{brief.customerName || 'Name not given'}</strong>
                        <span className="fine">{brief.headline}</span>
                      </button>
                    </td>
                    <td>{MODES[brief.mode].short}</td>
                    <td>
                      <span className={`badge pill-${brief.stage}`}>{STAGE_LABEL[brief.stage]}</span>
                    </td>
                    <td>{URGENCY_LABEL[brief.urgency]}</td>
                    <td className="money">{brief.quote ? formatRange(brief.quote.priced.grandLowCents, brief.quote.priced.grandHighCents) : '—'}</td>
                    <td>{formatWhen(brief.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <section className="share">
          <div>
            <h2 className="serif">Customer links</h2>
            <p className="fine">People open these in the phone browser. Nothing to install.</p>
          </div>
          <label className="field">
            <span>Business name on the call</span>
            <span className="inline-field">
              <input value={draftName} onChange={(event) => setDraftName(event.target.value)} />
              <button type="button" className="btn btn-primary" disabled={draftName.trim() === businessName} onClick={() => void onSaveName()}>
                Save
              </button>
            </span>
          </label>
          {(['hvac', 'auto-body'] as const).map((mode) => {
            const url = `${origin}${MODES[mode].path}`;
            return (
              <div className="copy-row" key={mode}>
                <div>
                  <strong>{MODES[mode].label}</strong>
                  <span>{url}</span>
                </div>
                <button type="button" className="btn btn-ghost" onClick={() => void onCopy(mode, url)}>
                  {copied === mode ? 'Copied' : 'Copy'}
                </button>
              </div>
            );
          })}
        </section>
        <section className="share">
          <div>
            <h2 className="serif">Website embed</h2>
            <p className="fine">Paste this on the shop site. The frame asks for the camera and microphone. No extra service is required.</p>
          </div>
          {(['hvac', 'auto-body'] as const).map((mode) => {
            const embedUrl = `${origin}/embed/${mode}`;
            const snippet = `<iframe src="${embedUrl}" title="Start a video quote" style="width:100%;max-width:420px;height:740px;border:0;border-radius:16px" allow="camera; microphone; autoplay"></iframe>`;
            return (
              <div className="copy-row" key={`embed-${mode}`}>
                <div>
                  <strong>{MODES[mode].label}</strong>
                  <span>{snippet}</span>
                </div>
                <button type="button" className="btn btn-ghost" onClick={() => void onCopy(`embed-${mode}`, snippet)}>
                  {copied === `embed-${mode}` ? 'Copied' : 'Copy embed'}
                </button>
              </div>
            );
          })}
        </section>
        </div>
      </main>
      {selected && (
        <JobWorkspace
          job={selected}
          businessName={businessName}
          onClose={() => setSelected(null)}
          onChange={onJob}
        />
      )}
    </Shell>
  );
}

function JobCard({ brief, active, onOpen }: { brief: VisualBrief; active: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="job-card" data-testid="brief-card" aria-pressed={active} onClick={onOpen}>
      <span className="row tight">
        <span className={`badge badge-${brief.urgency}`}>{URGENCY_LABEL[brief.urgency]}</span>
        <span className="badge badge-mode">{MODES[brief.mode].short}</span>
      </span>
      <strong>{brief.customerName || 'Name not given'}</strong>
      <em>{brief.headline}</em>
      <small>{brief.quote ? formatRange(brief.quote.priced.grandLowCents, brief.quote.priced.grandHighCents) : 'No estimate yet'}</small>
    </button>
  );
}

function FilterGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: (readonly [string, string])[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="filter-group">
      <span>{label}</span>
      {options.map(([id, name]) => (
        <button type="button" key={id || 'all'} className="chip" aria-pressed={value === id} onClick={() => onChange(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}
