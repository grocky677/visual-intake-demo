import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import axe from 'axe-core';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://api.openai.com wss://api.openai.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https: wss:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function serve(root) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) {
      res.writeHead(400);
      res.end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    const ext = path.extname(file);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

async function check(label, rootArg, route) {
  const root = path.resolve(rootArg);
  const server = await serve(root);
  const port = server.address().port;
  const page = await browser.newPage();
  const csp = [];
  page.on('console', (msg) => {
    if (/content security policy/i.test(msg.text())) csp.push(msg.text());
  });
  await page.exposeBinding('reportCsp', (_source, detail) => {
    csp.push(detail);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      window.reportCsp(`${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });
  const axeFile = path.join(root, 'axe.js');
  fs.writeFileSync(axeFile, axe.source);
  await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForTimeout(800);
  await page.addScriptTag({ url: '/axe.js' });
  const result = await page.evaluate(async () => window.axe.run(document, { resultTypes: ['violations'] }));
  await page.close();
  fs.rmSync(path.join(root, 'axe.js'), { force: true });
  await new Promise((resolve) => server.close(resolve));
  return { label, violations: result.violations, csp };
}

const pages = [
  ['hvac trade call page', 'dist-trade', '/'],
  ['main call page', 'dist/client', '/call/hvac'],
];
const report = [];
for (const [label, root, route] of pages) {
  if (!fs.existsSync(root)) continue;
  report.push(await check(label, root, route));
}
await browser.close();
fs.writeFileSync('/tmp/axe-report.json', JSON.stringify(report, null, 2));
for (const page of report) {
  console.log(`\n${page.label}: ${page.violations.length} axe violations, ${page.csp.length} CSP events`);
  for (const violation of page.violations) {
    console.log(`- ${violation.id}: ${violation.help} (${violation.nodes.length})`);
    console.log(`  ${violation.nodes.slice(0, 3).map((node) => node.target.join(' ')).join(' | ')}`);
  }
  for (const event of page.csp) console.log(`  CSP ${event}`);
}
const failed = report.some((page) => page.violations.length || page.csp.length);
process.exit(failed ? 2 : 0);
