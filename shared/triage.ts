import { clip } from './clean';
import { relabelGenericFrames } from './frameSet';
import { stripPromptLeak } from './promptLeak';
import { safetyBanner as applianceSafetyBanner } from './copy/appliance';
import { safetyBanner as autoSafetyBanner } from './copy/autoBody';
import { safetyBanner as electricalSafetyBanner } from './copy/electrical';
import { safetyBanner as fenceSafetyBanner } from './copy/fence';
import { safetyBanner as hvacSafetyBanner } from './copy/hvac';
import { safetyBanner as plumbingSafetyBanner } from './copy/plumbing';
import { safetyBanner as roofingSafetyBanner } from './copy/roofing';
import { activeBurn, coMention, electricalBurn, gasMention } from './safetySignals';
import type { Mode, TranscriptLine, Urgency } from './types';

const HVAC_BRANDS = [
  'American Standard',
  'Mitsubishi',
  'Honeywell',
  'Aprilaire',
  'Coleman',
  'Carrier',
  'Lennox',
  'Goodman',
  'Bryant',
  'Trane',
  'Rheem',
  'Daikin',
  'Bosch',
  'Amana',
  'York',
  'Heil',
  'Payne',
  'Ruud',
  'Nest',
  'Ecobee',
];

const MAKES = [
  'Mercedes-Benz',
  'Chevrolet',
  'Volkswagen',
  'Mitsubishi',
  'Cadillac',
  'Chrysler',
  'Mercedes',
  'Porsche',
  'Subaru',
  'Hyundai',
  'Toyota',
  'Nissan',
  'Honda',
  'Lexus',
  'Acura',
  'Mazda',
  'Dodge',
  'Tesla',
  'Jeep',
  'Chevy',
  'Buick',
  'Volvo',
  'Ford',
  'Audi',
  'BMW',
  'GMC',
  'Ram',
  'Kia',
];

const MAKE_ALIAS: Record<string, string> = {
  Chevy: 'Chevrolet',
  Mercedes: 'Mercedes-Benz',
};

const COLORS = [
  'charcoal',
  'burgundy',
  'silver',
  'black',
  'white',
  'brown',
  'beige',
  'green',
  'orange',
  'yellow',
  'gray',
  'grey',
  'gold',
  'navy',
  'blue',
  'red',
  'tan',
];

const PANELS: [RegExp, string][] = [
  [/\bfront bumper\b/i, 'Front bumper'],
  [/\brear bumper\b/i, 'Rear bumper'],
  [/\bquarter panel\b/i, 'Quarter panel'],
  [/\bdriver(?:'s)? door\b/i, 'Driver door'],
  [/\bpassenger(?:'s)? door\b/i, 'Passenger door'],
  [/\btaillights?\b|\btail lights?\b/i, 'Taillight'],
  [/\bheadlights?\b|\bhead lights?\b/i, 'Headlight'],
  [/\bwindshield\b/i, 'Windshield'],
  [/\btailgate\b/i, 'Tailgate'],
  [/\bbumper\b/i, 'Bumper'],
  [/\bhood\b/i, 'Hood'],
  [/\btrunk\b/i, 'Trunk'],
  [/\broof\b/i, 'Roof'],
  [/\bfender\b/i, 'Fender'],
  [/\bmirror\b/i, 'Mirror'],
  [/\brocker\b/i, 'Rocker'],
  [/\bdoor\b/i, 'Door'],
  [/\bwheel\b/i, 'Wheel'],
];

const DAMAGES: [RegExp, string][] = [
  [/\bpaint transfer\b/i, 'Paint transfer'],
  [/\bclear coat\b/i, 'Clear coat'],
  [/\bscratche?s?\b/i, 'Scratch'],
  [/\bdents?\b|\bdented\b/i, 'Dent'],
  [/\bscuffs?\b|\bscuffed\b/i, 'Scuff'],
  [/\bcrease[ds]?\b/i, 'Crease'],
  [/\bcracks?\b|\bcracked\b/i, 'Crack'],
  [/\bchips?\b|\bchipped\b/i, 'Chip'],
  [/\bhail\b/i, 'Hail'],
  [/\brust\b/i, 'Rust'],
  [/\btears?\b/i, 'Tear'],
  [/\bstains?\b/i, 'Stain'],
];

const ACTIVE_LEAK_RE = /\bactive (water )?leak\b|\bwater (is )?(pouring|gushing|flooding)\b|\bflooding\b|\bpouring water\b/i;
const NO_HEAT_RE = /\b(no|not|isn'?t|won'?t|without|lost)\s+heat(?:ing)?\b|\bno heat\b|\bfurnace (won'?t|doesn'?t|isn'?t|not)\b|\bblowing cold\b|\bheater (is )?(out|dead|broken)\b/i;
const NO_COOL_RE = /\b(no|not|isn'?t|won'?t|without|lost)\s+(cool(?:ing)?|a\/?c|air)\b|\bno (a\/?c|ac|cooling)\b|\bblowing warm\b|\b(ac|a\/c) (is )?(out|dead|broken)\b/i;
const EXTREME_COLD_RE = /\bfreezing\b|\bbelow zero\b|\bsingle digits\b|\bextreme cold\b|\bpipes might freeze\b|\bdangerously cold\b/i;
const EXTREME_HOT_RE = /\bheat wave\b|\bextreme heat\b|\bover 100\b|\bdangerously hot\b|\btriple digits\b/i;
const ICE_RE = /\b(ice|frozen|frost(?:ed|ing)?)\b/i;
const LEAK_RE = /\b(leak(?:ing)?|puddle|dripping|water)\b/i;
const NOISE_RE = /\b(grinding|squealing|banging|rattling|screeching)\b|\bloud noise\b/i;
const NO_START_RE = /\b(won'?t|doesn'?t|will not|does not) (turn on|start|come on|kick on)\b|\bno power\b/i;

export type LocalBrief = {
  urgency: Urgency;
  headline: string;
  summary: string;
  fields: Record<string, string>;
  prepNotes: string;
};

function userTextOf(transcript: TranscriptLine[]): string {
  return stripPromptLeak(
    transcript
      .filter((line) => line.role === 'user')
      .map((line) => line.text)
      .join('\n'),
  );
}

function findListed(text: string, items: string[]): string {
  const sorted = [...items].sort((a, b) => b.length - a.length);
  for (const item of sorted) {
    const re = new RegExp(`\\b${item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(text)) return item;
  }
  return '';
}

function capturePlateId(text: string, kind: 'model' | 'serial'): string {
  const re =
    kind === 'model'
      ? /(?:\bmodel(?:\s*(?:number|no\.?|#))?|\bm\/n)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i
      : /(?:\bserial(?:\s*(?:number|no\.?|#))?|\bs\/n)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i;
  const match = text.match(re);
  if (!match) return '';
  const value = match[1].toUpperCase();
  return /\d/.test(value) ? value : '';
}

function captureError(text: string): string {
  const labeled = text.match(/\b(?:error|alarm|fault)\s*(?:code)?\s*[:#-]?\s*([A-Z]{0,3}\d{1,4})\b/i);
  if (labeled?.[1]) return labeled[1].toUpperCase();
  const bare = text.match(/\b([EF]\d{1,3})\b/i);
  return bare?.[1]?.toUpperCase() ?? '';
}

function uniqueMatches(text: string, pairs: [RegExp, string][]): string {
  const found: string[] = [];
  for (const [re, label] of pairs) {
    if (re.test(text) && !found.includes(label)) found.push(label);
  }
  const specific = (generic: string, needle: string) =>
    found.some((label) => label !== generic && label.toLowerCase().includes(needle));
  return found
    .filter((label) => (label === 'Door' ? !specific('Door', 'door') : true))
    .filter((label) => (label === 'Bumper' ? !specific('Bumper', 'bumper') : true))
    .join(', ');
}

function hvacEquipment(text: string): string {
  const found: string[] = [];
  if (/\bmini[\s-]?split\b/i.test(text)) found.push('Mini-split');
  if (/\bheat pump\b/i.test(text)) found.push('Heat pump');
  if (/\bfurnace\b/i.test(text)) found.push('Furnace');
  if (/\bair handler\b/i.test(text)) found.push('Air handler');
  if (/\bcondenser\b|\boutdoor unit\b/i.test(text)) found.push('Condenser');
  if (/\bpackage unit\b/i.test(text)) found.push('Package unit');
  if (!found.length && /\bthermostat\b/i.test(text)) found.push('Thermostat');
  return found.join(', ');
}

function hvacIssue(text: string): string {
  const noHeat = NO_HEAT_RE.test(text);
  const noCool = NO_COOL_RE.test(text);
  if (gasMention(text) || coMention(text)) return 'Gas odor — safety';
  if (activeBurn(text)) return 'Burning, smoke, or sparking';
  if (electricalBurn(text)) return noHeat ? 'No heat — burnt fuse or electrical burn' : 'Burnt fuse or electrical burn';
  if (noHeat && EXTREME_COLD_RE.test(text)) return 'No heat in extreme cold';
  if (noCool && EXTREME_HOT_RE.test(text)) return 'No cooling in extreme heat';
  if (ACTIVE_LEAK_RE.test(text)) return 'Active water leak';
  if (noHeat) return 'No heat';
  if (noCool) return 'Not cooling';
  if (ICE_RE.test(text)) return 'Ice buildup';
  if (LEAK_RE.test(text)) return 'Water leak';
  if (captureError(text)) return 'Error code on the controls';
  if (NOISE_RE.test(text)) return 'Abnormal noise';
  if (NO_START_RE.test(text)) return 'System will not start';
  return 'General visual triage';
}

const APPLIANCE_BRANDS = [
  'KitchenAid',
  'Speed Queen',
  'Frigidaire',
  'Electrolux',
  'Whirlpool',
  'Maytag',
  'Samsung',
  'Kenmore',
  'Bosch',
  'Amana',
  'LG',
  'GE',
];

const PLUMBING_BRANDS = [
  'American Standard',
  'Bradford White',
  'A. O. Smith',
  'AO Smith',
  'Rheem',
  'Kohler',
  'Moen',
  'Delta',
  'Rinnai',
  'Navien',
];

/** Spoken age from the live call. Unknown or unsure answers stay empty. */
export function captureAge(text: string): string {
  if (!text.trim()) return '';
  if (/\b(?:don'?t know|do not know|not sure|no idea|unsure|couldn'?t say)\b/i.test(text) && /\b(?:old|age|year|years)\b/i.test(text)) {
    const known = text.match(/\b(?:about|around|roughly|maybe|approximately)?\s*(\d{1,2})\s*(?:years?(?:\s+old)?|yrs?(?:\s+old)?)\b/i);
    if (!known) return '';
  }
  const years = text.match(/\b(?:about|around|roughly|maybe|approximately)?\s*(\d{1,2})\s*(?:years?(?:\s+old)?|yrs?(?:\s+old)?)\b/i);
  if (years) return years[1] + ' years';
  const installed = text.match(/\b(?:installed|built|replaced|put in|from)\s+(?:in\s+)?(19[6-9]\d|20[0-2]\d)\b/i);
  return installed?.[1] ?? '';
}

function leakOrIce(text: string): string {
  const ice = ICE_RE.test(text);
  const water = LEAK_RE.test(text);
  if (ice && water) return 'Ice and water reported';
  if (ice) return 'Ice reported';
  if (water) return 'Water reported';
  return '';
}

export function urgencyFromUserText(mode: Mode, userText: string): Urgency {
  if (gasMention(userText) || coMention(userText) || activeBurn(userText)) return 'emergency';
  if (mode === 'hvac') {
    if (ACTIVE_LEAK_RE.test(userText)) return 'emergency';
    if ((NO_HEAT_RE.test(userText) && EXTREME_COLD_RE.test(userText)) || (NO_COOL_RE.test(userText) && EXTREME_HOT_RE.test(userText))) {
      return 'emergency';
    }
    if (
      electricalBurn(userText) ||
      NO_HEAT_RE.test(userText) ||
      NO_COOL_RE.test(userText) ||
      ICE_RE.test(userText) ||
      LEAK_RE.test(userText) ||
      captureError(userText) ||
      NOISE_RE.test(userText) ||
      NO_START_RE.test(userText)
    ) {
      return 'urgent';
    }
    return 'standard';
  }
  if (/\bno brakes\b|\bfuel (is )?leak/i.test(userText)) return 'emergency';
  if (/\bairbag\b|\bwon'?t (open|close|latch)\b|\bcan'?t (open|close) the door\b|\bheadlight\b|\bwindshield\b|\bwon'?t start\b/i.test(userText)) {
    return 'urgent';
  }
  return 'standard';
}

export function safetyBanner(mode: Mode, userText: string): string | null {
  if (mode === 'hvac') return hvacSafetyBanner(userText);
  if (mode === 'auto-body') return autoSafetyBanner(userText);
  if (mode === 'plumbing') return plumbingSafetyBanner(userText);
  if (mode === 'roofing') return roofingSafetyBanner(userText);
  if (mode === 'electrical') return electricalSafetyBanner(userText);
  if (mode === 'fence') return fenceSafetyBanner(userText);
  return applianceSafetyBanner(userText);
}

function isPriceSentence(sentence: string): boolean {
  return (
    /\$\s?\d/.test(sentence) ||
    /\b\d+\s+dollars\b/i.test(sentence) ||
    /\b(?:the |your |a )?(?:price|quote|estimate) (?:is|will be|comes to|would be|of)\b/i.test(sentence)
  );
}

function isDiySentence(sentence: string): boolean {
  return /\b(?:you (?:can|should|could)|try to|go ahead|simply|just)\b[\s\S]{0,90}\b(?:replace|repair|recharge|refill|add refrigerant|recover refrigerant|open the (?:electrical |service )?panel|cut the gas|jump (?:the |a )?wire|bypass|solder|braze)\b/i.test(
    sentence,
  );
}

export function sanitizeAssessment(text: string, fallback: string): string {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !isPriceSentence(part) && !isDiySentence(part));
  let out = parts.join(' ').trim();
  if (out.length < 40) out = fallback.trim();
  if (!/not a binding quote/i.test(out)) {
    out = `${out.replace(/[.\s]+$/, '')}. This is not a binding quote.`;
  }
  return out;
}

function genericFields(mode: Mode, userText: string): Record<string, string> {
  const brands = mode === 'appliance-repair' ? APPLIANCE_BRANDS : mode === 'plumbing' ? PLUMBING_BRANDS : [];
  return {
    brand: brands.length ? findListed(userText, brands) : '',
    model: capturePlateId(userText, 'model'),
    age: captureAge(userText),
    equipmentType: '',
    issueType: clip(userText, 160) || 'Service request',
    symptoms: userText ? clip(userText, 180) : '',
  };
}

function hvacFields(userText: string): Record<string, string> {
  const brand = findListed(userText, HVAC_BRANDS);
  return {
    brand,
    model: capturePlateId(userText, 'model'),
    serial: capturePlateId(userText, 'serial'),
    equipmentType: hvacEquipment(userText),
    issueType: hvacIssue(userText),
    errorCode: captureError(userText),
    symptoms: userText ? clip(userText, 180) : '',
    leakOrIce: leakOrIce(userText),
    age: captureAge(userText),
  };
}

function autoFields(userText: string): Record<string, string> {
  const rawMake = findListed(userText, MAKES);
  const make = MAKE_ALIAS[rawMake] ?? rawMake;
  const modelMatch = userText.match(/\bmodel(?:\s+number)?\s+(?:is\s+)?([A-Za-z0-9][A-Za-z0-9-]{1,24})/i);
  const model = modelMatch && !/^(?:number|no|name|is)$/i.test(modelMatch[1]) ? modelMatch[1] : '';
  const yearMatch = userText.match(/\b(19[8-9]\d|20[0-2]\d)\b/);
  const year = yearMatch && (make || /\byear\b/i.test(userText)) ? yearMatch[1] : '';
  const colorRaw = findListed(userText, COLORS);
  const color = colorRaw.toLowerCase() === 'grey' ? 'Gray' : colorRaw ? colorRaw[0].toUpperCase() + colorRaw.slice(1).toLowerCase() : '';
  const vinMatch = userText.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/);
  const interiorBits = userText
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => /\b(seat|dashboard|dash|headliner|carpet|airbag|upholstery|interior)\b/i.test(sentence));
  return {
    make,
    model,
    year,
    age: year ? year : captureAge(userText),
    color,
    vin: vinMatch?.[0] ?? '',
    affectedPanels: uniqueMatches(userText, PANELS),
    damageTypes: uniqueMatches(userText, DAMAGES),
    interiorNotes: interiorBits.join(' ').trim(),
  };
}

function headlineFor(mode: Mode, fields: Record<string, string>, urgency: Urgency): string {
  if (mode === 'hvac') {
    if (urgency === 'emergency' && /gas/i.test(fields.issueType)) return 'Gas odor — safety dispatch';
    const bits = [fields.issueType === 'General visual triage' ? '' : fields.issueType, fields.errorCode ? `code ${fields.errorCode}` : '', fields.brand].filter(Boolean);
    return bits.slice(0, 3).join(' · ') || 'HVAC visual walkthrough';
  }
  if (mode !== 'auto-body') return fields.issueType || 'Service visual walkthrough';
  const bits = [fields.affectedPanels, fields.damageTypes, fields.make].filter(Boolean);
  return bits.slice(0, 3).join(' · ') || 'Auto body visual walkaround';
}

function prepFallback(mode: Mode): string {
  return mode === 'hvac'
    ? 'Stage a visual diagnostic. The technician confirms the model, serial, and the fault on site before any parts are ordered. No price was quoted.'
    : 'Estimate prep only. Review the frames on site before writing any number. No binding price was given on the call.';
}

function prepNotesFor(mode: Mode, fields: Record<string, string>): string {
  if (mode === 'auto-body') {
    const panel = fields.affectedPanels || 'panels not named on the call';
    const damage = fields.damageTypes || 'damage not described in words';
    const vin = fields.vin ? `VIN captured: ${fields.vin}.` : 'VIN was not captured in the transcript.';
    return `Estimate prep only. Noted ${panel.toLowerCase()} with ${damage.toLowerCase()}. ${vin} Confirm the metal and the paint on site before promising a repair method. No price was given on the call.`;
  }
  const issue = fields.issueType;
  if (/gas/i.test(issue)) {
    return 'Do not troubleshoot gas piping from the camera. Confirm the caller is out of the area and the utility or emergency services have been contacted. Dispatch this as a safety visit. No price was quoted.';
  }
  if (/burnt fuse|electrical burn/i.test(issue)) {
    return 'Electrical safety visit, same day if possible. A burnt or blown fuse or burn marks were reported, so the technician finds what blew it before power is restored. Keep the caller away from the fuse, wiring, and control board. No repair steps were given on the call. No price was quoted.';
  }
  if (/burning|smoke|spark/i.test(issue)) {
    return 'Safety visit. Confirm the caller left the equipment alone. The technician inspects scorch, smoke, or electrical damage on site. No repair steps were given on the call.';
  }
  if (/ice/i.test(issue) || /ice/i.test(fields.leakOrIce)) {
    return 'Stage an airflow and coil inspection. Ice on a line is a technician finding, not a homeowner task. Confirm the filter and the data plate on site before ordering parts. No refrigerant handling was discussed. No price was quoted.';
  }
  if (/leak/i.test(issue)) {
    return 'The caller described water. Bring containment supplies and a condensate kit if the truck carries one. Find the source on site before ordering parts. No price was quoted.';
  }
  if (/cool/i.test(issue)) {
    return 'Cooling complaint. Stage a meter and a thermostat battery. Confirm the data-plate model on the frames before pulling parts. No price was quoted.';
  }
  if (/heat/i.test(issue)) {
    return 'Heating complaint. Stage a meter and a combustion-safety check for the technician on site. Do not direct the caller to open the furnace. No price was quoted.';
  }
  return prepFallback(mode);
}

export function buildLocalBrief(input: {
  mode: Mode;
  customerName: string;
  transcript: TranscriptLine[];
  snapshotLabels: string[];
}): LocalBrief {
  const userText = userTextOf(input.transcript);
  const snapshotLabels = relabelGenericFrames(input.mode, input.snapshotLabels);
  const fields =
    input.mode === 'hvac'
      ? hvacFields(userText)
      : input.mode === 'auto-body'
        ? autoFields(userText)
        : genericFields(input.mode, userText);
  const urgency = urgencyFromUserText(input.mode, userText);
  const who = input.customerName.trim() || (input.mode === 'hvac' ? 'The homeowner' : 'The customer');
  const said = userText
    ? `${who} reported: “${clip(userText, 240)}”.`
    : `${who} finished the guided camera walkthrough without an extra spoken description.`;
  const frames = snapshotLabels.length
    ? `Saved frames: ${snapshotLabels.join(', ')}.`
    : 'No still frames were saved.';
  const focus =
    input.mode === 'hvac'
      ? fields.issueType === 'General visual triage'
        ? 'The intake is a general visual triage.'
        : `The intake reads as ${fields.issueType.toLowerCase()}.`
      : fields.affectedPanels || fields.damageTypes
        ? `Frames and notes point to ${[fields.affectedPanels, fields.damageTypes].filter(Boolean).join(', ').toLowerCase()}.`
        : 'The intake is a general visual walkaround.';
  const tail =
    urgency === 'emergency'
      ? 'Treat this as a safety dispatch. No repair steps were given.'
      : input.mode === 'hvac' && electricalBurn(userText)
        ? 'Safety flag: burnt fuse or burn marks reported. Dispatch promptly; the caller should leave the fuse and wiring alone. A technician should confirm this on site.'
        : 'A technician should confirm this on site.';
  const summary = sanitizeAssessment(
    `${said} ${focus} ${frames} ${tail}`,
    `${who} completed a visual ${input.mode === 'hvac' ? 'HVAC' : 'auto body'} intake. ${frames} ${tail}`,
  );
  const prepNotes = sanitizeAssessment(prepNotesFor(input.mode, fields), prepFallback(input.mode));
  return {
    urgency,
    headline: headlineFor(input.mode, fields, urgency),
    summary,
    fields,
    prepNotes,
  };
}

export const URGENCY_RANK: Record<Urgency, number> = {
  standard: 0,
  urgent: 1,
  emergency: 2,
};

export function higherUrgency(a: Urgency, b: Urgency): Urgency {
  return URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b;
}
