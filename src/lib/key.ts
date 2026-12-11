const KEY = 'vi.geminiKey';

export function readGeminiKey(): string {
  try {
    return sessionStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}

export function writeGeminiKey(value: string): void {
  try {
    if (value.trim()) sessionStorage.setItem(KEY, value.trim());
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
}
