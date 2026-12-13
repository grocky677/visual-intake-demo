import { useEffect, useState, type CSSProperties } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { FrostedQuoteCard } from '../components/FrostedQuoteCard';
import { SettingsModal } from '../components/SettingsModal';
import { Shell } from '../components/Shell';
import { formatElapsed } from '../format';
import { unlockAudio } from '../lib/audio';
import { createCallAudio } from '../lib/openaiRealtime';
import { createCallMixer } from '../lib/callMix';
import { readLiveKey } from '../lib/key';
import { useCallSession } from '../session/useCallSession';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import type { Intake } from '../../shared/intake';
import { apiUrl, configuredTrade, lockedBusinessName } from '../lib/endpoint';
import { resolveCedarProvider } from '../../shared/provider';
import {
  INTAKE,
  MODES,
  businessModelLabel,
  callBanner,
  missingIntake,
  preCallHelper,
  requiredShots,
  tradeHeadline,
} from '../runtimeCopy';
import { frameCoach } from '../../shared/frameQuality';
import { fenceJobFromAnswers, quoteFence, SAMPLE_FENCE_JOB } from '../../shared/fenceQuote';
import { priceQuote, rateCardFor, type QuoteLineInput } from '../../shared/pricing';
import { URGENCY_LABEL, isMode, type Mode } from '../../shared/types';
import {
  RECORDING_NO_DETAIL,
  RECORDING_NO_LABEL,
  RECORDING_NOTE,
  RECORDING_QUESTION,
  RECORDING_YES_DETAIL,
  RECORDING_YES_LABEL,
  recordingDecision,
  type RecordingChoice,
} from '../../shared/recordingConsent';

const STANDALONE =
  import.meta.env.VITE_TRADE_SLUG === 'hvac' ||
  import.meta.env.VITE_TRADE_SLUG === 'plumbing' ||
  import.meta.env.VITE_TRADE_SLUG === 'roofing' ||
  import.meta.env.VITE_TRADE_SLUG === 'electrical' ||
  import.meta.env.VITE_TRADE_SLUG === 'appliance-repair' ||
  import.meta.env.VITE_TRADE_SLUG === 'auto-body' ||
  import.meta.env.VITE_TRADE_SLUG === 'fence';

export function CallPage() {
  const params = useParams();
  const location = useLocation();
  const hosted = location.pathname.startsWith('/b/');
  const slug = hosted ? params.slug || '' : 'noblezu-demo';
  const locked = STANDALONE ? configuredTrade() : null;
  const routeMode = STANDALONE ? locked : isMode(params.mode) ? params.mode : null;
  const [tenantMode, setTenantMode] = useState<Mode | null>(null);
  const mode = routeMode || tenantMode;
  const session = useCallSession();
  const info = mode ? MODES[mode] : null;
  const lockedName = lockedBusinessName();
  const [businessName, setBusinessName] = useState(lockedName || DEFAULT_BUSINESS_NAME);
  const [openaiConfigured, setOpenaiConfigured] = useState(false);
  const geminiConfigured = false;
  const liveModel = 'gemini-4-live';
  const realtimeModel = 'gpt-realtime-2.1';
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [configLoaded, setConfigLoaded] = useState(false);
  const [problem, setProblem] = useState('');
  const [duration, setDuration] = useState('');
  const [extras, setExtras] = useState<Record<string, string>>({});
  const [formTried, setFormTried] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [entryError, setEntryError] = useState('');
  const [captions, setCaptions] = useState(false);
  const [recordingChoice, setRecordingChoice] = useState<RecordingChoice | null>(null);
  const [accent, setAccent] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [consentText, setConsentText] = useState('');
  const [disclaimer, setDisclaimer] = useState('');
  const [gate, setGate] = useState<'open' | 'soon' | 'paused' | 'loading'>('loading');
  const [phone, setPhone] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const embed = location.pathname.startsWith('/embed/');

  useEffect(() => {
    let cancel = false;
    void fetch(apiUrl(`/api/public/tenants/${encodeURIComponent(slug)}/widget-config`))
      .then(async (response) => (response.ok ? response.json() : null))
      .then((config: { name?: string; openaiConfigured?: boolean; accentColor?: string; logoUrl?: string; consentText?: string; disclaimer?: string; trade?: string; status?: string; capReached?: boolean; phone?: string } | null) => {
        if (cancel || !config) {
          if (!cancel) setGate('open');
          return;
        }
        if (!lockedName) setBusinessName(config.name || DEFAULT_BUSINESS_NAME);
        setOpenaiConfigured(Boolean(config.openaiConfigured));
        setAccent(config.accentColor || '');
        setLogoUrl(config.logoUrl || '');
        setConsentText(config.consentText || '');
        // The shared demo tenant stores the HVAC disclaimer. A one-trade site uses its own line.
        if (!STANDALONE) setDisclaimer(config.disclaimer || '');
        setPhone(config.phone || '');
        if (!STANDALONE && !routeMode && isMode(config.trade)) setTenantMode(config.trade);
        if (config.status === 'draft' || config.status === 'paused') setGate('soon');
        else if (config.capReached) setGate('paused');
        else setGate('open');
        setConfigLoaded(true);
      })
      .catch(() => {
        if (!cancel) setGate('open');
      });
    return () => {
      cancel = true;
    };
  }, [slug, routeMode, lockedName]);

  useEffect(() => {
    if (!info) return;
    const headline = STANDALONE ? tradeHeadline(info.id) : businessModelLabel(info.id);
    document.title = headline === businessName ? headline : `${headline} · ${businessName}`;
  }, [info, businessName]);

  if (!hosted && (!mode || !info)) return <Navigate to="/" replace />;
  if (hosted && gate === 'loading') {
    return (
      <Shell>
        <main className="page"><p className="fine">Loading…</p></main>
      </Shell>
    );
  }
  if (hosted && (gate === 'soon' || gate === 'paused')) {
    return (
      <Shell>
        <main className="page">
          <section className="entry-card">
            <h1 className="serif" data-testid="business-name">{businessName}</h1>
            <p className="lede" data-testid="closed-message">
              {gate === 'paused' ? `Video quotes are paused for today — call us at ${phone || 'the shop'}` : `Opening soon — call us at ${phone || 'the shop'}`}
            </p>
          </section>
        </main>
      </Shell>
    );
  }
  if (!mode || !info) return <Navigate to="/" replace />;
  const activeMode = mode;
  const shownDisclaimer = STANDALONE ? info.safety : disclaimer;

  function onStart() {
    const intake: Intake = { problem: problem.trim(), duration, extras };
    const missing = missingIntake(activeMode, intake);
    const decision = recordingDecision(recordingChoice, Date.now());
    if (missing.length || !decision) {
      setFormTried(true);
      setEntryError(
        !decision
          ? 'Please choose Yes or No for recording before starting.'
          : 'Please fill in ' + missing.join(', ') + ' before starting the call.',
      );
      window.setTimeout(() => {
        const target = document.querySelector(!decision ? '[data-testid="consent-banner"]' : '[data-testid="entry-error"]');
        target?.scrollIntoView({ block: 'center' });
      }, 0);
      return;
    }
    // Everything that unlocks sound has to happen here, inside the tap and before any await.
    const ctx = unlockAudio();
    // Resume inside this click so the mixed mic + agent track is not left suspended.
    void ctx.resume();
    const audioEl = createCallAudio();
    const mixer = createCallMixer(ctx);
    mixer.resume();
    const resolved = resolveCedarProvider({ pastedKey: readLiveKey(), openaiConfigured, configLoaded });
    if (!resolved.provider) {
      audioEl.remove();
      mixer.close();
      setEntryError('Live voice is not set up yet. Add OPENAI_API_KEY on the server or an sk- key in Settings.');
      setSettingsOpen(true);
      return;
    }
    setEntryError('');
    void session.start({
      mode: activeMode,
      engine: 'openai',
      apiKey: resolved.key,
      businessName,
      customerName,
      customerPhone,
      customerEmail,
      audioEl,
      mixer,
      intake,
      consentAt: decision.consentAt,
      recordingOptOut: decision.recordingOptOut,
      consentChoice: recordingChoice ?? undefined,
      tenantSlug: slug,
    });
  }

  if (session.phase === 'live' || session.phase === 'ending') {
    const statusLabel =
      session.liveStatus === 'offline' ? 'Waiting for signal' : session.liveStatus === 'reconnecting' ? 'Reconnecting' : session.indicator === 'connecting' ? 'Connecting' : session.indicator === 'speaking' ? 'Speaking' : session.hearing ? 'Hearing you' : 'Listening';
    const providerLabel = 'Live · cedar';
    return (
      <section className={`stage${session.flash ? ' flash' : ''}`}>
        <video
          ref={session.videoRef}
          className={`stage-video${session.facing === 'user' ? ' mirror' : ''}`}
          playsInline
          muted
          autoPlay
        />
        <div className="scrim" />
        <header className="call-bar" data-testid="call-bar">
          <span className="mini-pill">
            <span className={session.indicator === 'speaking' ? 'pulse hot' : 'pulse'} />
            {statusLabel}
          </span>
          <span className="mini-pill" data-testid="provider-pill">{providerLabel}</span>
          <span className="mini-pill">{formatElapsed(session.elapsed)}</span>
          <span className="mini-pill" data-testid="frame-count">{session.snapshots.length}</span>
          <button
            type="button"
            className="mini-pill cc"
            data-testid="cc-toggle"
            aria-pressed={captions}
            onClick={() => setCaptions((value) => !value)}
          >
            CC
          </button>
        </header>
        {session.soundBlocked && (
          <button type="button" className="sound-pill" data-testid="enable-sound" onClick={session.enableSound}>
            Tap to enable sound
          </button>
        )}
        <p className="sr-only" aria-live="polite">{session.assistantCaption}</p>
        <ol className="shot-check" data-testid="required-shots">
          {requiredShots(activeMode).map((shot) => {
            const done = !session.missingShots.includes(shot.label);
            return (
              <li key={shot.label} className={done ? 'done' : ''}>
                {done ? '✓' : '○'} {shot.label}
              </li>
            );
          })}
        </ol>
        {session.frameHint !== 'ok' && (
          <p className="quality-hint" role="status" data-testid="quality-hint">
            {frameCoach(session.frameHint)}
          </p>
        )}
        {confirmEnd && session.missingShots.length > 0 && (
          <p className="quality-hint" role="status">
            Still need: {session.missingShots.join(', ')}. End anyway if you cannot take them.
          </p>
        )}
        {session.degraded && <p className="safety-banner calm">Live voice dropped. The camera is still on. Photos and notes will save when you end the call.</p>}
        {callBanner(activeMode) ? <p className="safety-banner" data-testid="electrical-safety">{callBanner(activeMode)}</p> : null}
        {session.safety && <p className="safety-banner">{session.safety}</p>}
        {session.micBlocked && <p className="safety-banner calm">Microphone is blocked. The camera still records the walkthrough.</p>}
        {(session.liveStatus === 'reconnecting' || session.liveStatus === 'offline') && (
          <p className="status-pill" data-testid="reconnecting" role="status">
            <span className="pulse hot" />
            {session.liveStatus === 'offline' ? 'Waiting for signal…' : 'Reconnecting…'}
          </p>
        )}
        {session.liveWarning && (
          <div className="safety-banner calm">
            <p>{session.liveWarning}</p>
          </div>
        )}
        {captions && (
          <div className="caption-card" data-testid="caption">
            {session.userCaption && <p className="caption-user">{session.userCaption}</p>}
            <p>{session.assistantCaption || 'Listening…'}</p>
          </div>
        )}
        <div className="facetime-bar">
          <button type="button" className="ft" aria-label="Flip camera" onClick={session.flipCamera}>
            <FlipIcon />
          </button>
          <button
            type="button"
            className="ft"
            aria-pressed={session.muted}
            aria-label={session.muted ? 'Unmute microphone' : 'Mute microphone'}
            onClick={session.toggleMute}
          >
            {session.muted ? <MicOffIcon /> : <MicIcon />}
          </button>
          <button
            type="button"
            className={session.torchOn ? 'ft torch on' : 'ft torch'}
            data-testid="torch"
            aria-pressed={session.torchOn}
            aria-label={session.torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
            onClick={() => void session.toggleTorch()}
          >
            <TorchIcon />
          </button>
          <button type="button" className="ft capture" data-testid="capture" aria-label="Take a photo" onClick={session.capture}>
            <ShutterIcon />
            <span className="capture-label">Photo</span>
          </button>
          <button
            type="button"
            className="ft end"
            data-testid="end-call"
            aria-label="End call and generate brief"
            disabled={session.phase === 'ending'}
            onClick={() => {
              if (session.missingShots.length && !confirmEnd) {
                setConfirmEnd(true);
                session.nudgeMissing();
                return;
              }
              void session.endCall();
            }}
          >
            <EndIcon />
          </button>
        </div>
        {session.photoNote && (
          <p className="photo-toast" data-testid="photo-toast" role="status">
            {session.photoNote}
          </p>
        )}
        {session.phase === 'ending' && <div className="ending-mask">Saving the brief…</div>}
      </section>
    );
  }

  if (session.phase === 'done') {
    const brief = session.brief;
    return (
      <Shell action={STANDALONE ? undefined : <Link to="/dashboard">Owner desk</Link>}>
        <main className="page">
          <section className="done-card">
            <p className="kicker">Visual job brief</p>
            <h1 className="serif">{session.saveError ? 'The brief did not save' : "Brief saved — you're all set!"}</h1>
            {brief && (
              <p className={`badge badge-${brief.urgency}`} data-testid="done-urgency">
                {URGENCY_LABEL[brief.urgency]}
              </p>
            )}
            <p data-testid="done-summary">{session.saveError || 'Your call, photos, and video are saved. You can leave this page.'}</p>
            <p className="fine">
              {businessName} will review the frames. A lead tech approves any estimate before it is final. Nothing on this call was a binding price.
            </p>
            {session.safety && <p className="note">{session.safety}</p>}
            <div className="row">
              {session.saveError && (
                <button type="button" className="btn btn-primary" onClick={session.retrySave}>
                  Try saving again
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={session.reset}>
                Start another call
              </button>
              {STANDALONE ? null : (
                <Link className="btn btn-ghost" to="/dashboard">
                  Open the owner desk
                </Link>
              )}
            </div>
          </section>
        </main>
      </Shell>
    );
  }

  return (
    <Shell
      action={
        embed ? undefined : (
          <button type="button" className="text-btn" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
        )
      }
    >
      <main className={embed ? 'page embed' : 'page'} style={accent ? ({ ['--accent']: accent, ['--gold']: accent, ['--pine']: accent, ['--pine-2']: accent } as CSSProperties) : undefined}>
        <section className="entry-card">
          {STANDALONE ? null : <Link className="back" to="/">All modes</Link>}
          {logoUrl ? <img className="tenant-logo" alt="" src={logoUrl} /> : null}
          <p className="entry-business" data-testid="business-name">{businessName}</p>
          <h1 className="serif trade-headline" data-testid="trade-headline">{STANDALONE ? tradeHeadline(activeMode) : businessModelLabel(activeMode)}</h1>
          <p className="trade-helper" data-testid="trade-helper">{preCallHelper(activeMode)}</p>
          <p className="lede">A live visual call for dispatch. The camera stays in the browser.</p>
          <ol className="checklist" data-testid="guided-steps">
            {info.shots.map((shot) => (
              <li key={shot}>{shot}</li>
            ))}
          </ol>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onStart();
            }}
          >
            <label className="field">
              <span>Your name <em>optional</em></span>
              <input data-testid="customer-name" value={customerName} autoComplete="name" onChange={(event) => setCustomerName(event.target.value)} />
            </label>
            <label className="field">
              <span>Phone number <em>optional</em></span>
              <input data-testid="customer-phone" value={customerPhone} inputMode="tel" autoComplete="tel" onChange={(event) => setCustomerPhone(event.target.value)} />
            </label>
            <label className="field">
              <span>Email (Gmail) <em>optional</em></span>
              <input
                data-testid="customer-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="name@gmail.com"
                value={customerEmail}
                onChange={(event) => setCustomerEmail(event.target.value)}
              />
            </label>
            <div className="intake" data-testid="intake-form">
              <p className="intake-title">Quick questions before the call</p>
              <label className={`field${formTried && !problem.trim() ? ' invalid' : ''}`}>
                <span>{INTAKE[activeMode].problemLabel}</span>
                <textarea
                  data-testid="intake-problem"
                  rows={2}
                  maxLength={500}
                  value={problem}
                  placeholder={INTAKE[activeMode].problemPlaceholder}
                  onChange={(event) => setProblem(event.target.value)}
                />
              </label>
              <div className={`field${formTried && !duration ? ' invalid' : ''}`}>
                <span>{INTAKE[activeMode].durationLabel || 'How long has it been like this?'}</span>
                <div className="chips" role="group" aria-label="How long" data-testid="intake-duration">
                  {INTAKE[activeMode].durationOptions.map((option) => (
                    <button key={option} type="button" className="chip" aria-pressed={duration === option} onClick={() => setDuration(option)}>
                      {option}
                    </button>
                  ))}
                </div>
              </div>
              {INTAKE[activeMode].fields.map((field) =>
                field.kind === 'choice' ? (
                  <div key={field.id} className={`field${formTried && field.required && !extras[field.id] ? ' invalid' : ''}`}>
                    <span>
                      {field.label} {!field.required && <em>optional</em>}
                    </span>
                    <div className="chips" role="group" aria-label={field.label} data-testid={`intake-${field.id}`}>
                      {field.options?.map((option) => (
                        <button
                          key={option}
                          type="button"
                          className="chip"
                          aria-pressed={extras[field.id] === option}
                          onClick={() => setExtras((prev) => ({ ...prev, [field.id]: option }))}
                        >
                          {option}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <label key={field.id} className={`field${formTried && field.required && !extras[field.id]?.trim() ? ' invalid' : ''}`}>
                    <span>
                      {field.label} {!field.required && <em>optional</em>}
                    </span>
                    <input
                      data-testid={`intake-${field.id}`}
                      maxLength={120}
                      value={extras[field.id] || ''}
                      placeholder={field.placeholder}
                      onChange={(event) => setExtras((prev) => ({ ...prev, [field.id]: event.target.value }))}
                    />
                  </label>
                ),
              )}
            </div>
            {(activeMode === 'fence' || activeMode === 'roofing') && (
              <RangeCard mode={activeMode} problem={problem} extras={extras} />
            )}
            <div
              className={`consent-banner${formTried && !recordingChoice ? ' invalid' : ''}`}
              data-testid="consent-banner"
              role="group"
              aria-labelledby="recording-question"
            >
              {consentText && <p data-testid="consent-text">{consentText}</p>}
              <p id="recording-question" className="consent-question">{RECORDING_QUESTION}</p>
              <p className="consent-note">{RECORDING_NOTE}</p>
              <div className="consent-choice">
                <label className={`consent-option yes${recordingChoice === 'yes' ? ' selected' : ''}`}>
                  <input
                    data-testid="consent-yes"
                    type="radio"
                    name="recording-consent"
                    value="yes"
                    checked={recordingChoice === 'yes'}
                    onChange={() => setRecordingChoice('yes')}
                  />
                  <span className="consent-mark" aria-hidden="true" />
                  <span className="consent-copy">
                    <em>Recommended</em>
                    <strong>{RECORDING_YES_LABEL}</strong>
                    <small>{RECORDING_YES_DETAIL}</small>
                  </span>
                </label>
                <label className={`consent-option no${recordingChoice === 'no' ? ' selected' : ''}`}>
                  <input
                    data-testid="consent-no"
                    type="radio"
                    name="recording-consent"
                    value="no"
                    checked={recordingChoice === 'no'}
                    onChange={() => setRecordingChoice('no')}
                  />
                  <span className="consent-mark" aria-hidden="true" />
                  <span className="consent-copy">
                    <em>Call continues</em>
                    <strong>{RECORDING_NO_LABEL}</strong>
                    <small>{RECORDING_NO_DETAIL}</small>
                  </span>
                </label>
              </div>
              <p className="consent-hint" id="consent-hint" data-testid="consent-hint">
                {recordingChoice === 'yes'
                  ? 'The greeting will say this call is recorded.'
                  : recordingChoice === 'no'
                    ? 'The greeting will say you chose not to save a recording.'
                    : 'Choose Yes or No to start. Nothing is selected yet.'}
              </p>
            </div>
            {callBanner(activeMode) ? <p className="safety-banner" data-testid="electrical-safety">{callBanner(activeMode)}</p> : null}
            {shownDisclaimer && <p className="note" data-testid="disclaimer">{shownDisclaimer}</p>}
            <p className="fine">Live voice assistant (calm male voice). The server key stays off the page.</p>
            {(entryError || session.error) && (
              <p className="error-banner" data-testid="entry-error">
                {entryError || session.error}
              </p>
            )}
            <button
              type="submit"
              className={`btn btn-primary big${recordingChoice ? '' : ' awaiting-choice'}`}
              data-testid="start-call"
              disabled={session.phase === 'starting' || !recordingChoice}
              aria-describedby="consent-hint"
            >
              {session.phase === 'starting' ? 'Opening camera…' : 'Start live visual call'}
            </button>
          </form>
          <p className="note">{info.safety}</p>
        </section>
      </main>
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        openaiConfigured={openaiConfigured}
        geminiConfigured={geminiConfigured}
        liveModel={liveModel}
        realtimeModel={realtimeModel}
      />
    </Shell>
  );
}

function RangeCard({ mode, problem, extras }: { mode: Mode; problem: string; extras: Record<string, string> }) {
  if (mode === 'fence') {
    const typed = fenceJobFromAnswers({ ...extras, problem });
    const sample = typed.linearFeet <= 0;
    const priced = quoteFence(sample ? SAMPLE_FENCE_JOB : typed);
    return (
      <FrostedQuoteCard
        title={sample ? 'Sample · Jet Fence & Gate' : 'Jet Fence & Gate'}
        lines={priced.lines.map((line) => ({
          id: line.id,
          label: line.description,
          lowCents: line.lowCents,
          highCents: line.highCents,
          note: line.notes,
        }))}
        lowCents={priced.grandLowCents}
        highCents={priced.grandHighCents}
        note={
          sample
            ? 'Sample range for 120 ft of 6 ft wood privacy with one walk gate. Type the run above and this card follows the price book. Not a binding price. Posts set in concrete are included in the per-foot rate.'
            : 'Range from the fence price book: linear feet times the material and height, plus gates, removal, and adders. Not a binding price. The crew confirms feet and grade on site.'
        }
      />
    );
  }
  const card = rateCardFor('roofing');
  const lines: QuoteLineInput[] = [
    { id: 'look', code: 'DIAG', description: 'Ground-level roof inspection', kind: 'diagnostic', scenario: 'base', qtyHundredths: 100, taxable: false, creditsTowardRepair: false, notes: '', priceSource: 'card' },
    {
      id: 'shingles',
      code: 'SHINGLE-BDL',
      description: 'Architectural shingles, 2 squares (6 bundles)',
      kind: 'part',
      scenario: 'base',
      qtyHundredths: 600,
      taxable: true,
      creditsTowardRepair: false,
      notes: '',
      priceSource: 'card',
    },
    { id: 'flash', code: 'FLASHING', description: 'Step and drip flashing (2)', kind: 'part', scenario: 'base', qtyHundredths: 200, taxable: true, creditsTowardRepair: false, notes: '', priceSource: 'card' },
    { id: 'underlay', code: 'UNDERLAY', description: 'Synthetic underlayment (1 roll)', kind: 'part', scenario: 'base', qtyHundredths: 100, taxable: true, creditsTowardRepair: false, notes: '', priceSource: 'card' },
    { id: 'labor', code: 'LABOR', description: 'Repair labor, 6 hr at $85/hr', kind: 'labor', scenario: 'base', qtyHundredths: 600, taxable: true, creditsTowardRepair: false, notes: '', priceSource: 'card' },
  ];
  const priced = priceQuote(lines, card, { creditDiagnosticFee: false });
  return (
    <FrostedQuoteCard
      title="Roofing range"
      lines={priced.lines.map((line) => ({ id: line.id, label: line.description, lowCents: line.lowCents, highCents: line.highCents }))}
      lowCents={priced.grandLowCents}
      highCents={priced.grandHighCents}
      note="Sample repair of about 2 squares of shingles, from the roofing price book, including parts, labor, and tax. Not a binding price. Stay on the ground. The crew confirms the repair after the walkthrough."
    />
  );
}

function TorchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 3h6l-1 5h3L10 21l1.2-7H8L9 3Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function FlipIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 7h7a4 4 0 0 1 0 8H8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M10 4 7 7l3 3M14 20l3-3-3-3" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M6 11a6 6 0 0 0 12 0M12 17v4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function MicOffIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 9v2a3 3 0 0 0 5 2M15 11V6a3 3 0 0 0-5.2-2M6 11a6 6 0 0 0 9.5 4.8M12 17v4M5 5l14 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function ShutterIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="6.5" fill="currentColor" />
    </svg>
  );
}

function EndIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 9.5c3.2-2 10.8-2 14 0l-1.2 2.4a12 12 0 0 1-11.6 0L5 9.5Z" fill="currentColor" transform="rotate(135 12 12)" />
    </svg>
  );
}
