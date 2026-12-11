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
