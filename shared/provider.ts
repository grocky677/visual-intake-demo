import type { LiveProvider, ProviderChoice } from './types';

export function resolveLiveProvider(input: {
  preference: ProviderChoice;
  pastedKey: string;
  openaiConfigured: boolean;
  geminiConfigured: boolean;
}): { provider: LiveProvider | null; key: string } {
  const key = input.pastedKey.trim();
  if (key) {
    const openaiKey = key.startsWith('sk-');
    if (input.preference === 'gemini' || (input.preference === 'auto' && !openaiKey)) {
      return { provider: 'gemini', key };
    }
    return { provider: 'openai', key };
  }
  if (input.preference === 'openai' && input.openaiConfigured) return { provider: 'openai', key: '' };
  if (input.preference === 'gemini' && input.geminiConfigured) return { provider: 'gemini', key: '' };
  if (input.preference === 'auto' || input.preference === 'openai' || input.preference === 'gemini') {
    if (input.preference !== 'gemini' && input.openaiConfigured) return { provider: 'openai', key: '' };
    if (input.preference !== 'openai' && input.geminiConfigured) return { provider: 'gemini', key: '' };
  }
  return { provider: null, key: '' };
}

/**
 * Live calls use only OpenAI Realtime with the cedar voice. There is no Gemini or browser-voice route.
 * When the config has not loaded yet (slow network, cold start), still try OpenAI: the server answers
 * with a clear error if no key is set, instead of silently dropping to a demo voice.
 */
export function resolveCedarProvider(input: { pastedKey: string; openaiConfigured: boolean; configLoaded: boolean }): {
  provider: 'openai' | null;
  key: string;
} {
  const key = input.pastedKey.trim();
  if (key.startsWith('sk-')) return { provider: 'openai', key };
  if (input.openaiConfigured || !input.configLoaded) return { provider: 'openai', key: '' };
  return { provider: null, key: '' };
}
