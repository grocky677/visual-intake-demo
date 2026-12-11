import { useEffect, useState } from 'react';
import { readLiveKey, readProviderChoice, writeLiveKey, writeProviderChoice } from '../lib/key';
import type { ProviderChoice } from '../../shared/types';

export function SettingsModal({
  open,
  onClose,
  openaiConfigured,
  geminiConfigured,
  liveModel,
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
  const [choice, setChoice] = useState<ProviderChoice>('auto');

  useEffect(() => {
    if (!open) return;
    setKey(readLiveKey());
    setChoice(readProviderChoice());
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
          OpenAI Realtime is used when its key is available. Otherwise Gemini Live. Practice keeps a demo voice on the phone when neither key is set.
        </p>
        <p className="fine" data-testid="server-keys">
          Server OpenAI key: {openaiConfigured ? 'ready' : 'not set'}. Server Gemini key: {geminiConfigured ? 'ready' : 'not set'}.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            writeLiveKey(key);
            writeProviderChoice(choice);
            onClose();
          }}
        >
          <div className="segment" role="group" aria-label="Live provider">
            {(['auto', 'openai', 'gemini'] as const).map((option) => (
              <button key={option} type="button" aria-pressed={choice === option} onClick={() => setChoice(option)}>
                {option === 'auto' ? 'Auto' : option === 'openai' ? 'OpenAI' : 'Gemini'}
              </button>
            ))}
          </div>
          <label className="field">
            <span>API key for this tab</span>
            <input
              type="password"
              value={key}
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-… or a Gemini key"
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <p className="fine">
            A key starting with sk- opens OpenAI Realtime ({realtimeModel}, voice cedar). Any other key opens Gemini Live ({liveModel}, voice Aoede). It stays in this tab and is not saved on the brief.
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
        </form>
      </div>
    </div>
  );
}