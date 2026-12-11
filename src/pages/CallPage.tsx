import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { getConfig } from '../api';
import { SettingsModal } from '../components/SettingsModal';
import { Shell } from '../components/Shell';
import { formatElapsed } from '../format';
import { unlockAudio } from '../lib/audio';
import { createCallAudio } from '../lib/openaiRealtime';
import { readLiveKey, readProviderChoice } from '../lib/key';
import { useCallSession } from '../session/useCallSession';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { MODES } from '../../shared/modes';
import { resolveLiveProvider } from '../../shared/provider';
import { URGENCY_LABEL, isMode } from '../../shared/types';

export function CallPage() {
  const params = useParams();
  const mode = isMode(params.mode) ? params.mode : null;
  const session = useCallSession();
  const info = mode ? MODES[mode] : null;
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);
  const [openaiConfigured, setOpenaiConfigured] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [liveModel, setLiveModel] = useState('gemini-4-live');
  const [realtimeModel, setRealtimeModel] = useState('gpt-realtime-2.1');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [engine, setEngine] = useState<'practice' | 'live'>('practice');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [entryError, setEntryError] = useState('');
  const [captions, setCaptions] = useState(false);

  useEffect(() => {
    if (!info) return;
    document.title = `${info.label} · Visual Intake`;
    void getConfig()
      .then((config) => {
        setBusinessName(config.businessName);
        setOpenaiConfigured(config.openaiConfigured);
        setGeminiConfigured(config.geminiConfigured);
        setLiveModel(config.liveModel);
        setRealtimeModel(config.realtimeModel);
        if (config.openaiConfigured || config.geminiConfigured || readLiveKey()) setEngine('live');
      })
      .catch(() => undefined);
  }, [info]);

  if (!mode || !info) return <Navigate to="/" replace />;
  const activeMode = mode;

  function onStart() {
    // Everything that unlocks sound has to happen here, inside the tap and before any await.
    unlockAudio();
    const audioEl = engine === 'practice' ? undefined : createCallAudio();
    if (engine === 'practice') {
      setEntryError('');
      void session.start({
        mode: activeMode,
        engine: 'practice',
        apiKey: '',
        businessName,
        customerName,
        customerPhone,
      });
      return;
    }
    const resolved = resolveLiveProvider({
      preference: readProviderChoice(),
      pastedKey: readLiveKey(),
      openaiConfigured,
      geminiConfigured,
    });
    if (!resolved.provider) {
      setEntryError('Add an OpenAI or Gemini key in Settings, or switch to Practice. Practice still uses the camera and writes a brief.');
      setSettingsOpen(true);
      return;
    }
    setEntryError('');
    void session.start({
      mode: activeMode,
      engine: resolved.provider,
      apiKey: resolved.key,
      businessName,
      customerName,
      customerPhone,
      audioEl,
    });
  }

  if (session.phase === 'live' || session.phase === 'ending') {
    const statusLabel =
      session.indicator === 'connecting' ? 'Connecting' : session.indicator === 'speaking' ? 'Speaking' : session.hearing ? 'Hearing you' : 'Listening';
    const providerLabel = session.runningEngine === 'openai' ? 'OpenAI' : session.runningEngine === 'gemini' ? 'Gemini' : 'Demo voice';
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
        {session.safety && <p className="safety-banner">{session.safety}</p>}
        {session.micBlocked && <p className="safety-banner calm">Microphone is blocked. The camera still records the walkthrough.</p>}
        {session.liveWarning && (
          <div className="safety-banner calm">
            <p>{session.liveWarning}</p>
            {session.runningEngine !== 'practice' && (
              <button type="button" className="btn btn-lime" onClick={session.continueInPractice}>
                Continue in Practice
              </button>
            )}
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
          <button type="button" className="ft capture" data-testid="capture" aria-label="Capture snapshot" onClick={session.capture}>
            <ShutterIcon />
          </button>
          <button
            type="button"
            className="ft end"
            data-testid="end-call"
            aria-label="End call and generate brief"
            disabled={session.phase === 'ending'}
            onClick={() => void session.endCall()}
          >
            <EndIcon />
          </button>
        </div>
        {session.phase === 'ending' && <div className="ending-mask">Saving the brief…</div>}
      </section>
    );
  }

  if (session.phase === 'done') {
    const brief = session.brief;
    return (
      <Shell action={<Link to="/dashboard">Owner desk</Link>}>
        <main className="page">
          <section className="done-card">
            <p className="kicker">Visual job brief</p>
            <h1 className="serif">{session.saveError ? 'The brief did not save' : 'Sent to the desk'}</h1>
            {brief && (
              <p className={`badge badge-${brief.urgency}`} data-testid="done-urgency">
                {URGENCY_LABEL[brief.urgency]}
              </p>
            )}
            <p data-testid="done-summary">{session.saveError || brief?.summary}</p>
            <p className="fine">
              {businessName} will review the frames. A technician confirms the job on site. Nothing on this call was a binding price.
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
              <Link className="btn btn-ghost" to="/dashboard">
                Open the owner desk
              </Link>
            </div>
          </section>
        </main>
      </Shell>
    );
  }

  return (
    <Shell
      action={
        <button type="button" className="text-btn" onClick={() => setSettingsOpen(true)}>
          Settings
        </button>
      }
    >
      <main className="page">
        <section className="entry-card">
          <Link className="back" to="/">All modes</Link>
          <p className="kicker">{info.label}</p>
          <h1 className="serif" data-testid="business-name">{businessName}</h1>
          <p className="lede">A live visual call for dispatch. The camera stays in the browser.</p>
          <ol className="checklist">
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
              <span>Phone <em>optional</em></span>
              <input data-testid="customer-phone" value={customerPhone} inputMode="tel" autoComplete="tel" onChange={(event) => setCustomerPhone(event.target.value)} />
            </label>
            <div className="segment" role="group" aria-label="Call engine">
              <button type="button" aria-pressed={engine === 'practice'} onClick={() => setEngine('practice')}>
                Practice
              </button>
              <button type="button" aria-pressed={engine === 'live'} onClick={() => setEngine('live')}>
                Live voice
              </button>
            </div>
            <p className="fine">
              {engine === 'practice'
                ? 'Demo voice on this phone, real camera, a full walkthrough video, and a real brief. No API key.'
                : 'OpenAI Realtime or Gemini Live. The server key stays off the page. A key in Settings is only for this tab.'}
            </p>
            {(entryError || session.error) && <p className="error-banner">{entryError || session.error}</p>}
            <button type="submit" className="btn btn-primary big" data-testid="start-call" disabled={session.phase === 'starting'}>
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
