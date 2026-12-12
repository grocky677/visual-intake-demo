import { redactLog } from './redact';

export function logInfo(message: string): void {
  console.log(redactLog(message));
}

export function logWarn(message: string): void {
  console.warn(redactLog(message));
}

export function logError(message: string): void {
  console.error(redactLog(message));
}
