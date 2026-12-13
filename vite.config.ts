import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { isTradeSlug, tradeDescription, tradeHeadline } from './shared/tradeSite';

const COPY_FILE: Record<string, string> = {
  hvac: 'hvac',
  plumbing: 'plumbing',
  roofing: 'roofing',
  electrical: 'electrical',
  'appliance-repair': 'appliance',
  'auto-body': 'autoBody',
  fence: 'fence',
};

function tradeRuntimeSource(slug: string): string {
  const file = COPY_FILE[slug];
  return `import {
  callBanner as bannerText,
  clientMode,
  greetingFirst,
  helper,
  intake as intakeConfig,
  niche,
  practice,
  safetyBanner as tradeSafety,
  shots,
  standaloneHeadline,
} from '../shared/copy/${file}';
import { cleanBusinessName } from '../shared/clean';
import { greetingFrom, resumeGreetingInstructions } from '../shared/greeting';

export const MODES = { ${JSON.stringify(slug)}: clientMode };
export const INTAKE = { ${JSON.stringify(slug)}: intakeConfig };
export function preCallHelper() { return helper; }
export function tradeHeadline() { return standaloneHeadline; }
export function businessModelLabel() { return standaloneHeadline; }
export function callBanner() { return bannerText; }
export function requiredShots() { return shots; }
export function practiceSteps(_mode, businessName) { return practice(cleanBusinessName(businessName)); }
export function missedShotLabels(_mode, labels) {
  const blob = labels.join(' | ');
  return shots.filter((shot) => !shot.pattern.test(blob)).map((shot) => shot.label);
}
export function greetingInstructions(_mode, businessName, recordingOptOut = false) {
  return greetingFrom(businessName, greetingFirst, niche, recordingOptOut);
}
export { resumeGreetingInstructions };
export function safetyBanner(_mode, userText) { return tradeSafety(userText); }
export function missingIntake(_mode, intake) {
  const missing = [];
  if (!intake.problem.trim()) missing.push('what is wrong');
  if (!intake.duration.trim()) missing.push('how long it has been like this');
  for (const field of intakeConfig.fields) {
    if (field.required && !intake.extras[field.id]?.trim()) missing.push(field.label.toLowerCase());
  }
  return missing;
}
`;
}

function tradeHtml(slug: string): Plugin {
  return {
    name: 'trade-html',
    enforce: 'pre',
    load(id) {
      if (!slug) return null;
      if (!id.split('?')[0].endsWith('/src/runtimeCopy.ts')) return null;
      return tradeRuntimeSource(slug);
    },
    transformIndexHtml(html) {
      if (!slug) return html;
      const title = tradeHeadline(slug as 'hvac');
      const description = tradeDescription(slug as 'hvac');
      return html
        .replace('/src/main.tsx', '/src/trade-main.tsx')
        .replace('<title>Visual Intake</title>', `<title>${title}</title>`)
        .replace(/<meta name="description" content="[^"]*"\s*\/>/, `<meta name="description" content="${description}" />`);
    },
  };
}

const tradeSlug = process.env.VITE_TRADE_SLUG || process.env.TRADE_SLUG || '';
const tradeBuild = isTradeSlug(tradeSlug);

export default defineConfig({
  plugins: [react(), tradeHtml(tradeBuild ? tradeSlug : '')],
  build: {
    outDir: tradeBuild ? 'dist-trade' : 'dist/client',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        ws: true,
      },
    },
  },
});
