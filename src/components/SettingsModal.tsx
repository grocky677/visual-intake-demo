import { useEffect, useState } from 'react';
import { readLiveKey, writeLiveKey, writeProviderChoice } from '../lib/key';

export function SettingsModal({
  open,
  onClose,
  openaiConfigured,
  geminiConfigured: _geminiConfigured,
  liveModel: _liveModel,
  realtimeModel,
}: {
  open: boolean;
  onClose: () => void;
  openaiConfigured: boolean;
  geminiConfigured: boolean;
  liveModel: string;
  realtimeModel: string;
}) {
  const [key, setKey] = useState('');

  useEffect(() => {
    if (!open) return;
    setKey(readLiveKey());
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-back"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="row">
          <h2 id="settings-title" className="serif">Live voice</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
        <p className="fine">
          Live calls use OpenAI Realtime with the calm male voice cedar. There is no demo or browser voice on a live call.
        </p>
        <p className="fine" data-testid="server-keys">
          Server OpenAI key: {openaiConfigured ? 'ready' : 'not set'}.
        </p>
        {import.meta.env.PROD ? <p className="fine">Live calls use the key configured on the server.</p> : <form
          onSubmit={(event) => {
            event.preventDefault();
            writeLiveKey(key);
            writeLiveKey(key.trim().startsWith('sk-') ? key : '');
            writeProviderChoice('openai');
            onClose();
          }}
        >
          <label className="field">
            <span>API key for this tab</span>
            <input
              type="password"
              value={key}
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-…"
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <p className="fine">
            An sk- key opens OpenAI Realtime ({realtimeModel}, voice cedar) for this tab only. It stays in this tab and is not saved on the brief.
          </p>
          <div className="row">
            <button type="submit" className="btn btn-primary">Save in this tab</button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                writeLiveKey('');
                setKey('');
              }}
            >
              Clear key
            </button>
          </div>
        </form>}
      </div>
    </div>
  );
}