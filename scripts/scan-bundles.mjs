import fs from 'node:fs';
import path from 'node:path';

const roots = process.argv.slice(2);
const patterns = [
  /sk-[A-Za-z0-9]{8,}/,
  /AIza[0-9A-Za-z_-]{10,}/,
  /\bAC[0-9a-f]{32}\b/i,
];
const skip = /API key for this tab/;
let failed = false;

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full);
      continue;
    }
    if (!/\.(js|html|css|map)$/.test(entry.name)) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (skip.test(text)) {
      console.error(`paste-key box text in ${full}`);
      failed = true;
    }
    for (const pattern of patterns) {
      if (pattern.test(text)) {
        console.error(`secret-like string in ${full}`);
        failed = true;
        break;
      }
    }
  }
}

for (const root of roots) walk(root);
if (failed) process.exit(1);
console.log('bundle scan ok');
