const SECRET_PATTERNS: [RegExp, string][] = [
  [/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]'],
  [/AIza[0-9A-Za-z_-]{10,}/g, 'AIza[redacted]'],
  [/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]'],
  [/postgres(?:ql)?:\/\/([^:/?#]+):([^@/]+)@/gi, 'postgres://$1:[redacted]@'],
  [/mongodb(?:\+srv)?:\/\/([^:/?#]+):([^@/]+)@/gi, 'mongodb://$1:[redacted]@'],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]'],
  [/\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g, '[phone]'],
];

/** Strips API keys, database passwords, emails, and phone numbers from a log line. */
export function redactLog(message: string): string {
  let out = message;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redact(message: string, secret = ''): string {
  const stripped = secret ? message.split(secret).join('[redacted]') : message;
  return redactLog(stripped);
}
