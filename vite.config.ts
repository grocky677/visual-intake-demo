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
${slug === 'hvac' ? "import { ATTIC_GREETING_FIRST, furnaceLocation, hvacNeedsAtticFlow } from '../shared/callFlow';" : ''}

const TRADE = ${JSON.stringify(slug)};
export const MODES = { ${JSON.stringify(slug)}: clientMode };
export const INTAKE = { ${JSON.stringify(slug)}: intakeConfig };
export function preCallHelper() { return helper; }
export function tradeHeadline() { return standaloneHeadline; }
export function businessModelLabel() { return standaloneHeadline; }
export function callBanner() { return bannerText; }
export function requiredShots(_mode, context) {
  ${slug === 'hvac' ? "if (hvacNeedsAtticFlow(TRADE, context && context.intake, context && context.spoken)) return shots.filter((shot) => /thermostat/i.test(shot.label));" : ''}
  return shots;
}
export function practiceSteps(_mode, businessName) { return practice(cleanBusinessName(businessName)); }
export function missedShotLabels(_mode, labels, context) {
  const blob = labels.join(' | ');
  return requiredShots(_mode, context).filter((shot) => !shot.pattern.test(blob)).map((shot) => shot.label);
}
export function greetingInstructions(_mode, businessName, recordingOptOut = false, intake) {
  ${slug === 'hvac' ? `const attic = hvacNeedsAtticFlow(TRADE, intake);
  const first = attic ? ATTIC_GREETING_FIRST : greetingFirst;
  let text = greetingFrom(businessName, first, niche, recordingOptOut);
  const location = furnaceLocation(intake);
  if (location) text += ' The homeowner already said the furnace is in the ' + location.toLowerCase() + '.';
  if (attic) text += ' This is an attic furnace visit: warmly greet them, never ask them to climb into the attic or go upstairs to the unit, ask to see the thermostat if it is available, then ask short general questions about the furnace and the issue.';
  return text;` : `return greetingFrom(businessName, greetingFirst, niche, recordingOptOut);`}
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
