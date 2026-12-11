import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { getConfig } from '../api';
import { SettingsModal } from '../components/SettingsModal';
import { Shell } from '../components/Shell';
import { formatElapsed } from '../format';
import { unlockAudio } from '../lib/audio';
import { readGeminiKey } from '../lib/key';
import { useCallSession } from '../session/useCallSession';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { MODES } from '../../shared/modes';
import { URGENCY_LABEL, isMode } from '../../shared/types';

export function CallPage() {
  const params = useParams();
  const mode = isMode(params.mode) ? params.mode : null;
  const session = useCallSession();
  const info = mode ? MODES[mode] : null;
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [liveModel, setLiveModel] = useState('gemini-4-live');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [engine, setEngine] = useState<'practice' | 'live'>('practice');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [entryError, setEntryError] = useState('');

  useEffect(() => {
    if (!info) return;
    document.title = `${info.label} · Visual Intake`;
    void getConfig()
      .then((config) => {
        setBusinessName(config.businessName);
        setGeminiConfigured(config.geminiConfigured);
        setLiveModel(config.liveModel);
        if (config.geminiConfigured || readGeminiKey()) setEngine('live');
      })
      .catch(() => undefined);
  }, [info]);

  if (!mode || !info) return <Navigate to="/" replace />;
  const activeMode = mode;

  function onStart() {
    unlockAudio();
    const apiKey = readGeminiKey();
    if (engine === 'live' && !apiKey && !geminiConfigured) {
      setEntryError('Add a Gemini API key in Settings, or switch to Practice. Practice still uses the camera and writes a brief.');
      setSettingsOpen(true);
      return;
    }
    setEntryError('');
    void session.start({
      mode: activeMode,
      engine,
      apiKey,
      businessName,
      customerName,
      customerPhone,
    });
  }

  if (session.phase === 'live' || session.phase === 'ending') {
    const statusLabel =
      session.indicator === 'connecting' ? 'Connecting' : session.indicator === 'speaking' ? 'Speaking' : session.hearing ? 'Hearing you' : 'Listening';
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
        <header className="stage-top">
          <div className="live-pill">
            <span className={session.indicator === 'speaking' ? 'pulse hot' : 'pulse'} />
            <span>{session.runningEngine === 'practice' ? 'Practice' : 'Live'}</span>
            <span className="dot">·</span>
            <span>{statusLabel}</span>
          </div>
          <div className="stage-meta">
            <strong>{businessName}</strong>
            <span>{info.short}</span>
          </div>
          <div className="timer">
            <span>{formatElapsed(session.elapsed)}</span>
            <span data-testid="frame-count">{session.snapshots.length} frames</span>
          </div>
        </header>
        {session.safety && <p className="safety-banner">{session.safety}</p>}
        {session.micBlocked && <p className="safety-banner calm">Microphone is blocked. The camera still records frames for the brief.</p>}
        {session.liveWarning && (
          <div className="safety-banner calm">
            <p>{session.liveWarning}</p>
            {session.runningEngine === 'live' && (
              <button type="button" className="btn btn-lime" onClick={session.continueInPractice}>
                Continue in Practice
              </button>
            )}
          </div>
        )}
        <div className="stage-bottom">
          {session.step && (
            <p className="step-line">
              Step {session.step.index + 1} of {session.step.count} · {session.step.label}
            </p>
          )}
          <div className="caption" data-testid="caption" aria-live="polite">
            {session.userCaption && <p className="caption-user">{session.userCaption}</p>}
            <p>{session.assistantCaption || 'Camera is up. Hold the phone steady.'}</p>
          </div>
          {session.step && session.step.index < session.step.count - 1 && (
            <button type="button" className="btn btn-ghost light" data-testid="next-step" onClick={session.nextStep}>
              Next step
            </button>
          )}
          <button
            type="button"
            className="end-btn"
            data-testid="end-call"
            disabled={session.phase === 'ending'}
            onClick={session.endCall}
          >
            {session.phase === 'ending' ? 'Writing the brief…' : 'End call & generate brief'}
          </button>
          <div className="dock">
            <button type="button" className="round" aria-label="Flip camera" onClick={session.flipCamera}>
              <FlipIcon />
              <span>Flip</span>
            </button>
            <button
              type="button"
              className="round"
              aria-pressed={session.muted}
              aria-label={session.muted ? 'Unmute microphone' : 'Mute microphone'}
              onClick={session.toggleMute}
            >
              {session.muted ? <MicOffIcon /> : <MicIcon />}
              <span>{session.muted ? 'Muted' : 'Mic'}</span>
            </button>
            <button type="button" className="round capture" data-testid="capture" aria-label="Capture snapshot" onClick={session.capture}>
              <ShutterIcon />
              <span>Capture</span>
            </button>
          </div>
        </div>
        {session.phase === 'ending' && <div className="ending-mask">Writing the visual brief…</div>}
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
                Live Gemini
              </button>
            </div>
            <p className="fine">
              {engine === 'practice'
                ? 'Guided coach on this phone, real camera snapshots, and a real brief. No API key.'
                : geminiConfigured || readGeminiKey()
                  ? 'Two-way voice with Gemini. Frames and audio stream through this server so the key stays off the page.'
                  : 'Live voice needs a Gemini key in Settings, or the server GEMINI_API_KEY.'}
            </p>
            {(entryError || session.error) && <p className="error-banner">{entryError || session.error}</p>}
            <button type="submit" className="btn btn-primary big" data-testid="start-call" disabled={session.phase === 'starting'}>
              {session.phase === 'starting' ? 'Opening camera…' : 'Start live visual call'}
            </button>
          </form>
          <p className="note">{info.safety}</p>
        </section>
      </main>
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} geminiConfigured={geminiConfigured} liveModel={liveModel} />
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
      <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="12" cy="12" r="3" fill="currentColor" />
    </svg>
  );
}
