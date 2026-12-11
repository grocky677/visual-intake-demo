import { useEffect, useState } from 'react';
import { readGeminiKey, writeGeminiKey } from '../lib/key';

export function SettingsModal({
  open,
  onClose,
  geminiConfigured,
  liveModel,
}: {
  open: boolean;
  onClose: () => void;
  geminiConfigured: boolean;
  liveModel: string;
}) {
  const [key, setKey] = useState('');

  useEffect(() => {
    if (!open) return;
    setKey(readGeminiKey());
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
          <h2 id="settings-title" className="serif">Live Gemini</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
        <p className="fine">
          {geminiConfigured
            ? 'This server already has a Gemini key. A key saved here overrides it for this browser tab only.'
            : 'No server key is set. Paste a personal Gemini key to try the live voice call, or stay in Practice.'}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            writeGeminiKey(key);
            onClose();
          }}
        >
          <label className="field">
            <span>Gemini API key</span>
            <input
              type="password"
              value={key}
              autoComplete="off"
              spellCheck={false}
              placeholder="AI Studio key"
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <p className="fine">
            The key stays in this tab. It is sent only to this app so the server can open Gemini, and it is never written into a job brief. Live model: {liveModel}.
          </p>
          <div className="row">
            <button type="submit" className="btn btn-primary">Save in this tab</button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                writeGeminiKey('');
                setKey('');
              }}
            >
              Clear key
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
