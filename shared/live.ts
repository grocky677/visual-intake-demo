import type { Mode } from './types';

export type RelayClientMessage =
  | { type: 'start'; mode: Mode; apiKey?: string; businessName?: string }
  | { type: 'audio'; data: string }
  | { type: 'video'; data: string }
  | { type: 'mute' }
  | { type: 'stop' };

export type RelayServerMessage =
  | { type: 'ready' }
  | { type: 'audio'; data: string }
  | { type: 'transcript'; role: 'assistant' | 'user'; text: string; finished?: boolean }
  | { type: 'turnComplete' }
  | { type: 'interrupted' }
  | { type: 'error'; message: string };
