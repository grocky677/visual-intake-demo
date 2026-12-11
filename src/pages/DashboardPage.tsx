import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { deleteBrief, getConfig, listBriefs, saveBusinessName, updateBriefStatus } from '../api';
import { Shell } from '../components/Shell';
import { copyText, formatWhen } from '../format';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { fieldList } from '../../shared/fields';
import { PRECALL_PREFIX } from '../../shared/intake';
import { MODES } from '../../shared/modes';
import { STATUSES, STATUS_LABEL, URGENCY_LABEL, type BriefStatus, type Mode, type Urgency, type VisualBrief } from '../../shared/types';

type Filters = { mode: '' | Mode; urgency: '' | Urgency; status: '' | BriefStatus };

const EMPTY_FILTERS: Filters = { mode: '', urgency: '', status: '' };

export function DashboardPage() {
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);
  const [draftName, setDraftName] = useState(DEFAULT_BUSINESS_NAME);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [briefs, setBriefs] = useState<VisualBrief[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState('');
  const [lightbox, setLightbox] = useState<{ src: string; label: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    document.title = 'Owner desk · Visual Intake';
    void getConfig()
      .then((config) => {
        setBusinessName(config.businessName);
        setDraftName(config.businessName);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    listBriefs(filters)
      .then((rows) => {
        if (!cancel) {
          setBriefs(rows);
          setError('');
        }
      })
      .catch((err: unknown) => {
        if (!cancel) setError(err instanceof Error ? err.message : 'Could not load briefs');
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [filters]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (lightbox) setLightbox(null);
      else setSelectedId(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const selected = briefs.find((brief) => brief.id === selectedId) ?? null;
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

  async function onStatus(brief: VisualBrief, status: BriefStatus) {
    const next = await updateBriefStatus(brief.id, status);
    setBriefs((prev) => prev.map((item) => (item.id === next.id ? next : item)));
  }

  async function onDelete(brief: VisualBrief) {
    await deleteBrief(brief.id);
    setBriefs((prev) => prev.filter((item) => item.id !== brief.id));
    setSelectedId(null);
    setConfirmDelete(false);
  }

  return (
    <Shell action={<Link to="/">Customer links</Link>}>
      <main className="page desk">
        <header className="desk-head">
          <div>
            <p className="kicker">Owner desk</p>
            <h1 className="serif">{businessName}</h1>
          </div>
          <p className="fine">{loading ? 'Loading briefs…' : `${briefs.length} in this view`}</p>
        </header>

        <section className="share">
          <div>
            <h2 className="serif">Shareable customer links</h2>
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

        <div className="filters">
          <FilterGroup
            label="Mode"
            value={filters.mode}
            options={[
              ['', 'All'],
              ['hvac', 'HVAC'],
              ['auto-body', 'Auto body'],
            ]}
            onChange={(mode) => setFilters((prev) => ({ ...prev, mode: mode as Filters['mode'] }))}
          />
          <FilterGroup
            label="Urgency"
            value={filters.urgency}
            options={[
              ['', 'All'],
              ['emergency', 'Emergency'],
              ['urgent', 'Urgent'],
              ['standard', 'Standard'],
            ]}
            onChange={(urgency) => setFilters((prev) => ({ ...prev, urgency: urgency as Filters['urgency'] }))}
          />
          <FilterGroup
            label="Status"
            value={filters.status}
            options={[['', 'All'], ...STATUSES.map((status) => [status, STATUS_LABEL[status]] as [string, string])]}
            onChange={(status) => setFilters((prev) => ({ ...prev, status: status as Filters['status'] }))}
          />
        </div>
        {error && <p className="error-banner">{error}</p>}

        <div className="desk-grid">
          <div className="brief-list">
            {!loading && briefs.length === 0 && (
              <p className="empty">
                {filters.mode || filters.urgency || filters.status
                  ? 'Nothing matches these filters.'
                  : 'No briefs yet. Open a customer link and run a practice call.'}
              </p>
            )}
            {briefs.map((brief) => (
              <button
                type="button"
                key={brief.id}
                className={brief.id === selectedId ? 'brief-row active' : 'brief-row'}
                data-testid="brief-card"
                onClick={() => {
                  setSelectedId(brief.id);
                  setConfirmDelete(false);
                }}
              >
                {brief.snapshots[0] ? (
                  <img className="thumb" src={brief.snapshots[0].url} alt="" />
                ) : (
                  <span className="thumb empty-thumb">No frame</span>
                )}
                <span>
                  <span className="row tight">
                    <span className={`badge badge-${brief.urgency}`}>{URGENCY_LABEL[brief.urgency]}</span>
                    <span className="badge badge-mode">{MODES[brief.mode].short}</span>
                    {brief.source === 'sample' && <span className="badge badge-mode">Sample</span>}
                  </span>
                  <strong>{brief.customerName || 'Name not given'}</strong>
                  <em>{brief.headline}</em>
                  <small>
                    {formatWhen(brief.createdAt)} · {STATUS_LABEL[brief.status]}
                  </small>
                </span>
              </button>
            ))}
          </div>

          <aside className={selected ? 'ticket-pane open' : 'ticket-pane'} data-testid="ticket">
            {!selected && <p className="ticket-empty">Select a brief to read the job ticket.</p>}
            {selected && (
              <article>
                <div className="row">
                  <p className="kicker">{MODES[selected.mode].label}</p>
                  <button type="button" className="btn btn-ghost" onClick={() => setSelectedId(null)}>
                    Close
                  </button>
                </div>
                <div className="row tight">
                  <span className={`badge badge-${selected.urgency}`} data-testid="urgency">
                    {URGENCY_LABEL[selected.urgency]}
                  </span>
                  <span className={`source source-${selected.source}`}>
                    {selected.source === 'sample' ? 'Sample' : selected.source === 'practice' ? 'Practice' : 'Live call · cedar'}
                  </span>
                </div>
                <h2 className="serif">{selected.headline}</h2>
                {selected.snapshots[0] && (
                  <button
                    type="button"
                    className="hero-shot"
                    onClick={() => setLightbox({ src: selected.snapshots[0].url, label: selected.snapshots[0].label })}
                  >
                    <img src={selected.snapshots[0].url} alt={selected.snapshots[0].label} />
                  </button>
                )}
                <p className="who">
                  <strong>{selected.customerName || 'Name not given'}</strong>
                  {selected.customerPhone ? <a href={`tel:${selected.customerPhone}`}>{selected.customerPhone}</a> : <span>No phone</span>}
                  <span>{formatWhen(selected.createdAt)}</span>
                </p>
                <p>{selected.summary}</p>
                <div className="status-row" role="group" aria-label="Brief status">
                  {STATUSES.map((status) => (
                    <button
                      type="button"
                      key={status}
                      aria-pressed={selected.status === status}
                      onClick={() => void onStatus(selected, status)}
                    >
                      {STATUS_LABEL[status]}
                    </button>
                  ))}
                </div>
                {Object.keys(selected.fields).some((key) => key.startsWith(PRECALL_PREFIX)) && (
                  <section className="precall" data-testid="precall">
                    <h3>Customer's pre-call form</h3>
                    <dl className="fields">
                      {Object.entries(selected.fields)
                        .filter(([key]) => key.startsWith(PRECALL_PREFIX))
                        .map(([key, value]) => (
                          <div key={key}>
                            <dt>{key.slice(PRECALL_PREFIX.length)}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                    </dl>
                  </section>
                )}
                <h3>What dispatch has</h3>
                <dl className="fields">
                  {fieldList(selected.mode).map(([key, label]) => (
                    <div key={key}>
                      <dt>{label}</dt>
                      <dd>{selected.fields[key]?.trim() || 'Not captured'}</dd>
                    </div>
                  ))}
                </dl>
                <h3>Prep notes</h3>
                <p className="prep">{selected.prepNotes}</p>
                <p className="fine">Visual dispatch and triage. No binding price is issued from the call. Electrical, refrigerant, and gas-line work stays with the technician on site.</p>
                <h3>Album</h3>
                {selected.hasRecording ? (
                  <video
                    className="album-video"
                    controls
                    playsInline
                    preload="metadata"
                    src={selected.recordingUrl}
                    data-testid="album-video"
                  />
                ) : (
                  <p className="fine">No walkthrough video was saved for this brief.</p>
                )}
                {selected.snapshots.length === 0 && <p className="fine">No still frames were saved.</p>}
                <div className="film">
                  {selected.snapshots.map((shot) => (
                    <button type="button" key={shot.index} onClick={() => setLightbox({ src: shot.url, label: shot.label })}>
                      <img src={shot.url} alt={shot.label} />
                      <span>{shot.label}</span>
                    </button>
                  ))}
                </div>
                <h3>Transcript</h3>
                <ol className="transcript">
                  {selected.transcript.map((line, index) => (
                    <li key={`${line.at}-${index}`} className={line.role}>
                      <span>{line.role === 'assistant' ? 'Assistant' : 'Caller'}</span>
                      {line.text}
                    </li>
                  ))}
                </ol>
                {selected.transcript.length === 0 && <p className="fine">No transcript was saved.</p>}
                <div className="row">
                  {confirmDelete ? (
                    <>
                      <button type="button" className="btn btn-danger" onClick={() => void onDelete(selected)}>
                        Confirm remove
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(true)}>
                      Remove this brief
                    </button>
                  )}
                </div>
              </article>
            )}
          </aside>
        </div>
      </main>
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)} role="presentation">
          <figure onClick={(event) => event.stopPropagation()}>
            <img src={lightbox.src} alt={lightbox.label} />
            <figcaption>{lightbox.label}</figcaption>
          </figure>
        </div>
      )}
    </Shell>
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
