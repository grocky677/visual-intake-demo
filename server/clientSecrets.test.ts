import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ROOTS = ['src', 'public', 'shared', 'index.html'];
const FILES = /\.(ts|tsx|js|mjs|html|css|svg|json)$/;
const PATTERNS: [string, RegExp][] = [
  ['openai', /sk-[A-Za-z0-9]{12,}/],
  ['gemini', /AIza[0-9A-Za-z_-]{20,}/],
  ['aws', /AKIA[0-9A-Z]{16}/],
  ['private-key', /BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY/],
  ['postgres', /postgres(?:ql)?:\/\/[^:\s'"]+:[^@\s'"]+@/],
  ['github', /ghp_[A-Za-z0-9]{20,}/],
  ['slack', /xox[baprs]-[A-Za-z0-9-]{10,}/],
];

function files(entry: string): string[] {
  const full = path.join(ROOT, entry);
  if (!statSync(full).isDirectory()) return [full];
  const found: string[] = [];
  for (const name of readdirSync(full)) {
    const child = path.join(full, name);
    if (statSync(child).isDirectory()) found.push(...files(path.relative(ROOT, child)));
    else if (FILES.test(name)) found.push(child);
  }
  return found;
}

test('browser source and public files contain no secret material', () => {
  const hits: string[] = [];
  for (const file of ROOTS.flatMap(files)) {
    const text = readFileSync(file, 'utf8');
    for (const [name, pattern] of PATTERNS) {
      if (pattern.test(text)) hits.push(`${name} in ${path.relative(ROOT, file)}`);
    }
  }
  assert.deepEqual(hits, []);
});
