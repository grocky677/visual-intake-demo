import type { ProviderChoice } from '../../shared/types';

const KEY = 'vi.liveKey';
const CHOICE = 'vi.liveProvider';

export function readLiveKey(): string {
  try {
    return sessionStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}

export function writeLiveKey(value: string): void {
  try {
    if (value.trim()) sessionStorage.setItem(KEY, value.trim());
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
}

export function readProviderChoice(): ProviderChoice {
  try {
    const value = sessionStorage.getItem(CHOICE);
    if (value === 'openai' || value === 'gemini' || value === 'auto') return value;
  } catch {
    /* private mode */
  }
  return 'auto';
}

export function writeProviderChoice(value: ProviderChoice): void {
  try {
    sessionStorage.setItem(CHOICE, value);
  } catch {
    /* private mode */
  }
}
