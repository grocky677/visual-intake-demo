import type { MissedShot } from './crm';
import { requiredShots } from './crm';
import type { Intake, IntakeField } from './intake';
import type { Mode } from './types';

/** Homeowner-facing categories on the first screen of an HVAC intake link. */
export const HVAC_CATEGORIES = [
  { id: 'heating', label: 'Heating', hint: 'No heat, cold air, or the furnace will not stay on' },
  { id: 'cooling', label: 'Cooling / AC', hint: 'Warm air, no cooling, or the AC cannot keep up' },
  { id: 'airflow', label: 'Airflow / Thermostat', hint: 'Weak vents, uneven rooms, or a thermostat that acts up' },
  { id: 'noise', label: 'Strange noise, smell, or leak', hint: 'Banging, burning, gas odor, musty air, or water' },
  { id: 'maintenance', label: 'Maintenance or replacement quote', hint: 'A tune-up, an aging system, or a quote to replace it' },
  { id: 'unsure', label: "I'm not sure what's wrong", hint: 'A normal quote walkthrough, the way a tech would do it' },
] as const;

export type HvacCategoryId = (typeof HVAC_CATEGORIES)[number]['id'];

export const HVAC_DURATION = ['Just started today', 'A few days', '1–2 weeks', 'Over a month', 'Not sure'] as const;

const SYSTEM_ALL = ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', 'Boiler or radiator', 'Electric heat', 'Window unit', 'Not sure'];

export type SurveyQuestion = {
  id: string;
  prompt: string;
  kind: 'choice' | 'text';
  options?: string[];
  placeholder?: string;
  required?: boolean;
};

const NOT_SURE = 'Not sure';

export const HVAC_QUESTIONS: Record<HvacCategoryId, SurveyQuestion[]> = {
  heating: [
    {
      id: 'symptom',
      prompt: 'What is the heating doing?',
      kind: 'choice',
      required: true,
      options: [
        'No heat at all',
        'Furnace is blowing cold air',
        'Heat starts, then shuts off',
        'Some rooms stay cold',
        'Thermostat calls for heat and nothing happens',
        NOT_SURE,
      ],
    },
    { id: 'duration', prompt: 'How long has it been like this?', kind: 'choice', required: true, options: [...HVAC_DURATION] },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Furnace', 'Heat pump', 'Boiler or radiator', 'Electric heat', 'Mini-split', NOT_SURE],
    },
    {
      id: 'comfort',
      prompt: 'How is the house right now?',
      kind: 'choice',
      required: true,
      options: ['House is uncomfortably cold', 'A bit chilly', 'Someone vulnerable is home', 'We can wait', NOT_SURE],
    },
    {
      id: 'error',
      prompt: 'Any error code or blinking light you can see without opening a panel?',
      kind: 'choice',
      required: true,
      options: ['Yes, I can see a code or blinking light', 'No code that I can see', NOT_SURE],
    },
    {
      id: 'filter',
      prompt: 'When was the filter last changed?',
      kind: 'choice',
      required: true,
      options: ['Changed recently', 'Overdue or dirty', NOT_SURE],
    },
  ],
  cooling: [
    {
      id: 'symptom',
      prompt: 'What is the cooling doing?',
      kind: 'choice',
      required: true,
      options: [
        'AC is blowing warm air',
        'No cool air and the unit will not start',
        'It cools, then shuts off',
        'Ice on the lines or the indoor unit',
        'Not cooling the house',
        NOT_SURE,
      ],
    },
    { id: 'duration', prompt: 'How long has it been like this?', kind: 'choice', required: true, options: [...HVAC_DURATION] },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Central AC', 'Heat pump', 'Mini-split', 'Window unit', NOT_SURE],
    },
    {
      id: 'comfort',
      prompt: 'How is the house right now?',
      kind: 'choice',
      required: true,
      options: ['House is too hot', 'A bit warm', 'Someone vulnerable is home', 'We can wait', NOT_SURE],
    },
    {
      id: 'outdoor',
      prompt: 'What is the outdoor unit doing?',
      kind: 'choice',
      required: true,
      options: ['Outdoor unit is running', 'Outdoor unit is not running', 'I have not looked outside', NOT_SURE],
    },
    {
      id: 'filter',
      prompt: 'When was the filter last changed?',
      kind: 'choice',
      required: true,
      options: ['Changed recently', 'Overdue or dirty', NOT_SURE],
    },
  ],
  airflow: [
    {
      id: 'symptom',
      prompt: 'What are you noticing?',
      kind: 'choice',
      required: true,
      options: [
        'Weak airflow from the vents',
        'Some rooms are much hotter or colder',
        'Thermostat is blank or will not respond',
        'The fan never stops',
        NOT_SURE,
      ],
    },
    { id: 'duration', prompt: 'How long has it been like this?', kind: 'choice', required: true, options: [...HVAC_DURATION] },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', NOT_SURE],
    },
    {
      id: 'fan',
      prompt: 'What is the fan set to?',
      kind: 'choice',
      required: true,
      options: ['Fan is set to Auto', 'Fan is set to On', 'I am not sure how to check', NOT_SURE],
    },
    {
      id: 'filter',
      prompt: 'When was the filter last changed?',
      kind: 'choice',
      required: true,
      options: ['Changed recently', 'Overdue or dirty', NOT_SURE],
    },
    {
      id: 'comfort',
      prompt: 'How much of the house is uncomfortable?',
      kind: 'choice',
      required: true,
      options: ['Uncomfortable in most of the house', 'Only one or two rooms', 'We can wait', NOT_SURE],
    },
  ],
  noise: [
    {
      id: 'symptom',
      prompt: 'What is happening?',
      kind: 'choice',
      required: true,
      options: [
        'Banging, rattling, or squealing',
        'Burning smell',
        'Gas smell or rotten egg odor',
        'Musty smell',
        'Water leak or a puddle by the unit',
        NOT_SURE,
      ],
    },
    {
      id: 'where',
      prompt: 'Where is it coming from?',
      kind: 'choice',
      required: true,
      options: ['Indoor furnace or air handler', 'Outdoor unit', 'At the vents', 'Near the thermostat', NOT_SURE],
    },
    { id: 'duration', prompt: 'How long has it been like this?', kind: 'choice', required: true, options: [...HVAC_DURATION] },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', NOT_SURE],
    },
    {
      id: 'happening',
      prompt: 'Is it happening right now?',
      kind: 'choice',
      required: true,
      options: ['Yes, right now', 'It comes and goes', NOT_SURE],
    },
    {
      id: 'comfort',
      prompt: 'How serious does it feel?',
      kind: 'choice',
      required: true,
      options: ['I left the area', 'The house is uncomfortable', 'It is annoying but we are safe', NOT_SURE],
    },
  ],
  maintenance: [
    {
      id: 'goal',
      prompt: 'What do you want quoted?',
      kind: 'choice',
      required: true,
      options: [
        'Seasonal tune-up',
        'Replacement quote for an older system',
        'Filter or a maintenance plan',
        'A second opinion before replacing',
        NOT_SURE,
      ],
    },
    {
      id: 'age',
      prompt: 'About how old is the system?',
      kind: 'choice',
      required: true,
      options: ['Under 5 years', '5–10 years', '10–15 years', 'Over 15 years', NOT_SURE],
    },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', 'Boiler or radiator', NOT_SURE],
    },
    {
      id: 'working',
      prompt: 'Is it working today?',
      kind: 'choice',
      required: true,
      options: ['It works, I just want it checked', 'It has a problem too', NOT_SURE],
    },
    {
      id: 'noticed',
      prompt: 'If something else is wrong, what have you noticed?',
      kind: 'text',
      placeholder: 'Optional. For example: weak cooling on the hottest days',
    },
    {
      id: 'duration',
      prompt: 'If there is a problem, how long has it been going on?',
      kind: 'choice',
      required: true,
      options: ['Not an ongoing problem', ...HVAC_DURATION],
    },
  ],
  unsure: [
    {
      id: 'noticed',
      prompt: 'What have you noticed, even if you are not sure what it means?',
      kind: 'text',
      placeholder: 'Optional. A noise, a room that feels off, a recent change',
    },
    {
      id: 'area',
      prompt: 'Does anything seem off?',
      kind: 'choice',
      required: true,
      options: ['Heating seems off', 'Cooling seems off', 'Airflow or the thermostat', 'A noise, smell, or leak', 'Nothing specific yet', NOT_SURE],
    },
    { id: 'duration', prompt: 'How long has it been like this?', kind: 'choice', required: true, options: [...HVAC_DURATION] },
    {
      id: 'systemType',
      prompt: 'What kind of system is it?',
      kind: 'choice',
      required: true,
      options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', NOT_SURE],
    },
    {
      id: 'comfort',
      prompt: 'How soon do you want help?',
      kind: 'choice',
      required: true,
      options: ['Uncomfortable enough to want help soon', 'We can wait for a normal visit', NOT_SURE],
    },
  ],
};

function unionOptions(id: string): string[] {
  const values = new Set<string>();
  for (const questions of Object.values(HVAC_QUESTIONS)) {
    const question = questions.find((item) => item.id === id);
    question?.options?.forEach((option) => values.add(option));
  }
  return [...values];
}

/** Fields stored on the job. Choice lists are the union of every branch so an answer is never dropped. */
export const HVAC_INTAKE_FIELDS: IntakeField[] = [
  { id: 'category', label: "What's going on", kind: 'choice', options: HVAC_CATEGORIES.map((item) => item.label) },
  { id: 'symptom', label: 'Symptom', kind: 'choice', options: unionOptions('symptom') },
  { id: 'systemType', label: 'System type', kind: 'choice', options: SYSTEM_ALL, required: true },
  { id: 'equipment', label: 'Brand and about how old', kind: 'text', placeholder: 'For example: Carrier, about 10 years' },
  { id: 'comfort', label: 'Comfort', kind: 'choice', options: unionOptions('comfort') },
  { id: 'urgency', label: 'How soon', kind: 'choice', options: ['Need someone today', 'This week is fine', 'Just planning ahead', NOT_SURE] },
  { id: 'error', label: 'Error light', kind: 'choice', options: unionOptions('error') },
  { id: 'filter', label: 'Filter', kind: 'choice', options: unionOptions('filter') },
  { id: 'outdoor', label: 'Outdoor unit', kind: 'choice', options: unionOptions('outdoor') },
  { id: 'where', label: 'Where it is', kind: 'choice', options: unionOptions('where') },
  { id: 'happening', label: 'Happening now', kind: 'choice', options: unionOptions('happening') },
  { id: 'fan', label: 'Fan setting', kind: 'choice', options: unionOptions('fan') },
  { id: 'goal', label: 'Quote goal', kind: 'choice', options: unionOptions('goal') },
  { id: 'age', label: 'System age', kind: 'choice', options: unionOptions('age') },
  { id: 'working', label: 'Working today', kind: 'choice', options: unionOptions('working') },
  { id: 'area', label: 'What seems off', kind: 'choice', options: unionOptions('area') },
  { id: 'noticed', label: 'What they noticed', kind: 'text', max: 240 },
  { id: 'email', label: 'Email', kind: 'text', max: 120 },
  { id: 'address', label: 'Street address', kind: 'text', max: 160 },
  { id: 'accessNotes', label: 'Access notes', kind: 'text', max: 160 },
];

const URGENCY_QUESTION: SurveyQuestion = {
  id: 'urgency',
  prompt: 'How soon do you want someone out?',
  kind: 'choice',
  required: true,
  options: ['Need someone today', 'This week is fine', 'Just planning ahead', NOT_SURE],
};

export function categoryId(label: string): HvacCategoryId | null {
  return HVAC_CATEGORIES.find((item) => item.label === label)?.id ?? null;
}

export function questionsFor(categoryLabel: string): SurveyQuestion[] {
  const id = categoryId(categoryLabel);
  if (!id) return [];
  const questions = HVAC_QUESTIONS[id].filter((question) => question.id !== 'urgency');
  if (id === 'unsure') return questions;
  return [...questions, URGENCY_QUESTION];
}

export type HvacContact = {
  name: string;
  phone: string;
  email: string;
  address: string;
  accessNotes: string;
};

export type HvacDraft = {
  category: string;
  symptom: string;
  duration: string;
  answers: Record<string, string>;
  contact: HvacContact;
};

export function emptyHvacDraft(): HvacDraft {
  return {
    category: '',
    symptom: '',
    duration: '',
    answers: {},
    contact: { name: '', phone: '', email: '', address: '', accessNotes: '' },
  };
}

export function answerFor(draft: HvacDraft, id: string): string {
  if (id === 'symptom') return draft.symptom;
  if (id === 'duration') return draft.duration;
  return draft.answers[id] || '';
}

export function surveyGaps(draft: HvacDraft): string[] {
  const gaps: string[] = [];
  if (!draft.category) gaps.push('what you need help with');
  for (const question of questionsFor(draft.category)) {
    if (!question.required) continue;
    if (!answerFor(draft, question.id).trim()) gaps.push(question.prompt.replace(/\?$/, '').toLowerCase());
  }
  return gaps;
}

export function contactGaps(contact: HvacContact): string[] {
  const gaps: string[] = [];
  if (contact.name.trim().length < 2) gaps.push('your full name');
  if (contact.phone.replace(/\D/g, '').length < 10) gaps.push('a phone number');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim())) gaps.push('an email address');
  if (contact.address.trim().length < 6) gaps.push('the street address');
  return gaps;
}

function composeProblem(draft: HvacDraft): string {
  const symptom = draft.symptom.trim();
  const noticed = (draft.answers.noticed || '').trim();
  if (draft.category === "I'm not sure what's wrong") {
    if (symptom && symptom !== NOT_SURE) return symptom;
    return noticed ? `I'm not sure what's wrong. Noticed: ${noticed}` : "I'm not sure what's wrong";
  }
  if (symptom && symptom !== NOT_SURE) return `${draft.category}: ${symptom}`;
  if (draft.answers.goal && draft.answers.goal !== NOT_SURE) return `${draft.category}: ${draft.answers.goal}`;
  if (noticed) return `${draft.category}: ${noticed}`;
  return draft.category;
}

export function surveyToIntake(draft: HvacDraft): Intake {
  const extras: Record<string, string> = {};
  if (draft.category) extras.category = draft.category;
  if (draft.symptom) extras.symptom = draft.symptom;
  for (const [key, value] of Object.entries(draft.answers)) {
    const cleaned = value.trim();
    if (cleaned) extras[key] = key === 'email' ? cleaned.toLowerCase() : cleaned;
  }
  const contact = draft.contact;
  if (contact.email.trim()) extras.email = contact.email.trim().toLowerCase();
  if (contact.address.trim()) extras.address = contact.address.trim();
  if (contact.accessNotes.trim()) extras.accessNotes = contact.accessNotes.trim();
  return { problem: composeProblem(draft).slice(0, 500), duration: draft.duration.trim(), extras };
}

export type HvacCallPlan = {
  key: string;
  unsure: boolean;
  safetyFirst: boolean;
  /** One line for the live call overlay. */
  banner: string;
  /** Plain-language problem the agent says back. */
  problemLine: string;
  /** First camera instruction, a verb phrase. */
  opening: string;
  /** What the greeting says the call is about. */
  greetingFocus: string;
  questions: string[];
  camera: string[];
  shots: MissedShot[];
};

type Ctx = {
  intake: Intake;
  text: string;
  category: string;
  symptom: string;
  system: string;
  where: string;
  area: string;
  goal: string;
};

function ctxOf(intake: Intake): Ctx {
  const extra = intake.extras || {};
  const text = [intake.problem, extra.symptom, extra.noticed, extra.goal, extra.area].filter(Boolean).join('\n');
  return {
    intake,
    text,
    category: extra.category || '',
    symptom: extra.symptom || '',
    system: (extra.systemType || '').toLowerCase(),
    where: (extra.where || '').toLowerCase(),
    area: extra.area || '',
    goal: extra.goal || '',
  };
}

function has(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

function heatPump(ctx: Ctx): boolean {
  return ctx.system.includes('heat pump');
}

const THERMOSTAT_HEAT: MissedShot = { label: 'Thermostat on Heat', pattern: /thermostat|heat mode/i };
const THERMOSTAT_COOL: MissedShot = { label: 'Thermostat on Cool', pattern: /thermostat|cool mode/i };
const THERMOSTAT: MissedShot = { label: 'Thermostat', pattern: /thermostat/i };
const VENT: MissedShot = { label: 'Supply vent', pattern: /vent|supply|register/i };
const FILTER: MissedShot = { label: 'Filter', pattern: /filter/i };
const FURNACE: MissedShot = { label: 'Furnace, panel closed', pattern: /furnace|air handler|indoor/i };
const INDOOR_UNIT: MissedShot = { label: 'Furnace or air handler', pattern: /furnace|air handler|indoor/i };
const ERROR_LIGHT: MissedShot = { label: 'Error light or code', pattern: /error|code|blink/i };
const PLATE: MissedShot = { label: 'Data plate', pattern: /plate|serial|model sticker|data plate/i };
const CONDENSER: MissedShot = { label: 'Outdoor condenser', pattern: /condenser|outdoor|heat pump/i };
const LINES: MissedShot = { label: 'Copper lines', pattern: /line|ice|copper/i };
const ACCESS: MissedShot = { label: 'Access path', pattern: /access|walkway|path|gate/i };
const OUTDOOR: MissedShot = { label: 'Outdoor unit', pattern: /outdoor|condenser|heat pump/i };

function durationPhrase(intake: Intake): string {
  const duration = intake.duration.trim();
  if (!duration || duration === NOT_SURE || duration === 'Not an ongoing problem') return '';
  return ` (${duration.toLowerCase()})`;
}

function plan(partial: Omit<HvacCallPlan, 'problemLine'> & { problemLine: string }, intake: Intake): HvacCallPlan {
  return { ...partial, problemLine: partial.problemLine + durationPhrase(intake) };
}

function heatingPlan(ctx: Ctx, variant: 'none' | 'cold' | 'short' | 'rooms' | 'dead' | 'general'): HvacCallPlan {
  const pump = heatPump(ctx);
  const problem =
    variant === 'none'
      ? 'there is no heat at all'
      : variant === 'cold'
        ? 'the furnace is blowing cold air'
        : variant === 'short'
          ? 'the heat starts and then shuts off'
          : variant === 'rooms'
            ? 'some rooms stay cold'
            : variant === 'dead'
              ? 'the thermostat calls for heat and nothing happens'
              : 'the heating is not right and they are not sure of the exact fault';
  const shots = [THERMOSTAT_HEAT, VENT, FURNACE, ERROR_LIGHT, FILTER, PLATE];
  if (pump) shots.push({ label: 'Outdoor heat pump', pattern: /outdoor|heat pump|condenser/i });
  return plan(
    {
      key: `heating-${variant}`,
      unsure: false,
      safetyFirst: false,
      banner: pump ? 'Heating problem — thermostat, furnace, then the outdoor heat pump' : 'Heating problem — thermostat, vents, furnace, and any error light',
      problemLine: problem,
      opening: 'show the thermostat set to Heat, close enough to read the set temperature and the room temperature',
      greetingFocus: `${problem}. Stay on heating: the thermostat in Heat, the air at a supply vent, the furnace with the panel closed, and any error light. Do not start on the outdoor condenser unless this is a heat pump.`,
      questions: [
        'Have them read the thermostat mode, the set point, and the room temperature. Skip this if the screen is already readable and they already said the numbers.',
        variant === 'dead'
          ? 'Ask whether the furnace clicks, the blower starts, or it stays completely silent when the thermostat calls for heat.'
          : variant === 'short'
            ? 'Ask whether it runs for a short time and then shuts off, and about how long a cycle lasts.'
            : variant === 'rooms'
              ? 'Ask which rooms stay cold and whether those vents are open.'
              : 'Ask whether the blower is running and whether the air at a supply vent is cold, lukewarm, or hot.',
        'Ask them to show any error code or blinking light they can see without opening the furnace panel. The panel stays closed. Never tell them to touch a fuse, the board, or the wiring.',
        'Ask once whether there is a gas smell, a burning smell, or a tripped breaker. If they report gas, smoke, or sparking now, stop and have them leave.',
        'Ask how cold the house is and whether anyone vulnerable is home, using the comfort answer they already gave instead of asking it twice.',
        pump
          ? 'This is a heat pump. Ask whether the outdoor unit is running or iced over, then show it from the ground. No ladders.'
          : 'Ask when the filter was changed only if they did not already say, and when the system last made real heat.',
      ],
      camera: [
        'Capture label "Thermostat on Heat": the screen showing Heat, both temperatures, and any alert.',
        'Capture label "Supply vent": a vent in the cold room while the system is calling for heat. Have them say if the air is cold or warm.',
        'Capture label "Furnace, panel closed": a wide shot of the indoor furnace or air handler. Do not have them open a panel or remove screws.',
        'Capture label "Error light or code": any blinking light or code visible from outside the cabinet. If none is visible, say so and move on.',
        'Capture label "Filter": the filter only if it slides out with no tools.',
        'Capture label "Data plate": the model and serial sticker, held steady.',
        ...(pump ? ['Capture label "Outdoor heat pump": the outdoor unit from the ground, including ice on the coil if any. Stay clear of a spinning fan.'] : []),
      ],
      shots,
    },
    ctx.intake,
  );
}

function coolingPlan(ctx: Ctx, variant: 'warm' | 'dead' | 'short' | 'ice' | 'weak' | 'general'): HvacCallPlan {
  const problem =
    variant === 'warm'
      ? 'the air conditioner is blowing warm air'
      : variant === 'dead'
        ? 'there is no cool air and the unit will not start'
        : variant === 'short'
          ? 'the cooling starts and then shuts off'
          : variant === 'ice'
            ? 'there is ice on the lines or the indoor unit'
            : variant === 'weak'
              ? 'the system runs but is not cooling the house'
              : 'the cooling is not right and they are not sure of the exact fault';
  const opening =
    variant === 'ice'
      ? 'show the ice on the lines or the indoor unit first, then the thermostat screen in Cool'
      : variant === 'dead'
        ? 'show the thermostat in Cool, then walk outside to the condenser so I can see whether the fan is spinning'
        : 'show the thermostat screen close enough to read Cool, the set temperature, and the room temperature';
  return plan(
    {
      key: `cooling-${variant}`,
      unsure: false,
      safetyFirst: false,
      banner:
        variant === 'ice'
          ? 'Ice on the system — show the ice, the thermostat, then the outdoor unit'
          : 'Cooling problem — thermostat on Cool, a vent, the filter, and the outdoor condenser',
      problemLine: problem,
      opening,
      greetingFocus: `${problem}. This call stays on cooling. Look at the thermostat in Cool, the air from a supply vent, the filter, and the outdoor condenser. Do not switch to a furnace-heat tour.`,
      questions: [
        'Have them read Cool mode, the set point, and the room temperature off the thermostat.',
        variant === 'warm'
          ? 'Have them hold a hand at a supply vent and say whether the air is warm, slightly cool, or barely moving.'
          : variant === 'dead'
            ? 'Ask whether the outdoor condenser fan is still, and whether they hear a hum or a click when the thermostat calls for cool. Use their outdoor-unit answer if they already gave it.'
            : variant === 'ice'
              ? 'Ask where the ice is — the outdoor copper lines, the indoor coil, or both — and tell them not to chip it off.'
              : variant === 'short'
                ? 'Ask how long it cools before it shuts off, and whether the outdoor fan stops at the same time.'
                : 'Ask which rooms never catch up, and whether the outdoor unit runs the whole time.',
        'Ask whether the outdoor condenser fan is spinning and whether leaves or debris are packed around it. Skip the question if they already said the outdoor unit is running or not, and go straight to showing it.',
        'Ask them to show the air filter if it slides out with no tools. Do not tell them to open a service panel.',
        'Ask whether they see ice on the copper lines or water under the indoor unit.',
        'Ask how hot the house feels and whether anyone vulnerable is home, without repeating a comfort answer they already gave.',
      ],
      camera: [
        variant === 'ice'
          ? 'Capture label "Copper lines": the ice, close enough to see it, without touching the coil.'
          : 'Capture label "Thermostat on Cool": mode, both temperatures, and any alert icon.',
        'Capture label "Supply vent": a vent while the system is calling for cool. Ask them to say what the air feels like.',
        'Capture label "Filter": the filter or the slot. No screwdrivers.',
        'Capture label "Outdoor condenser": a wide shot of the outdoor unit, the top fan, and the clearance around it. No ladders. Stay off a spinning fan.',
        'Capture label "Copper lines": the insulated copper lines at the outdoor unit, looking for ice.',
        'Capture label "Data plate": the model sticker on the condenser or the air handler, held steady.',
      ],
      shots: [variant === 'ice' ? LINES : THERMOSTAT_COOL, VENT, FILTER, CONDENSER, LINES, PLATE],
    },
    ctx.intake,
  );
}

function noisePlan(ctx: Ctx): HvacCallPlan {
  const outdoor = ctx.where.includes('outdoor');
  const vents = ctx.where.includes('vent');
  const opening = outdoor
    ? 'point the camera at the outdoor unit from a few feet back and tell me when the noise happens'
    : vents
      ? 'point the camera at the vent where the noise is loudest'
      : 'point the camera at the indoor furnace or air handler, panel closed, and tell me when the noise happens';
  return plan(
    {
      key: 'noise',
      unsure: false,
      safetyFirst: false,
      banner: 'Noise — show the unit that is making it, then the data plate',
      problemLine: 'there is a banging, rattling, or squealing noise',
      opening,
      greetingFocus: 'they hear banging, rattling, or squealing. Stay on the unit that is making the noise. Do not run a cooling-performance tour unless the noise leads you there.',
      questions: [
        'Ask what it sounds like, and whether it happens at startup, while it runs, or when it shuts off.',
        outdoor
          ? 'Ask them to show the outdoor unit while it runs, from the ground, clear of the fan.'
          : 'Ask them to show the indoor unit while it runs, with the panel closed.',
        'Ask once about a burning smell or a gas smell. If either is happening now, stop and have them leave.',
        'Ask about an error light they can see without opening a panel.',
        'Ask when it started and whether it is getting worse, if they have not already said.',
      ],
      camera: [
        outdoor
          ? 'Capture label "Outdoor unit": the outdoor unit while the noise is happening, from a safe distance.'
          : 'Capture label "Furnace, panel closed": the indoor unit while the noise is happening. Panel stays closed.',
        'Capture label "Thermostat": the mode and temperatures, so we know what the system is calling for.',
        'Capture label "Data plate": the model sticker if they can reach it without tools.',
        'Capture label "Filter": the filter only if it is already easy to slide out.',
      ],
      shots: [outdoor ? OUTDOOR : FURNACE, THERMOSTAT, PLATE, FILTER],
    },
    ctx.intake,
  );
}

function gasPlan(intake: Intake): HvacCallPlan {
  return plan(
    {
      key: 'gas',
      unsure: false,
      safetyFirst: true,
      banner: 'Gas smell — leave if it is happening now',
      problemLine: 'they reported a gas smell or rotten egg odor',
      opening: 'stay where you are. If you still smell gas, leave the house and call the gas utility before we look at anything',
      greetingFocus: 'they reported a gas smell. The first words are safety. Do not send them toward the furnace to look for the leak. Only continue a distant visual if they say the smell is gone and they are safe.',
      questions: [
        'Ask whether they still smell gas right now. If yes, tell them to leave, avoid light switches, and call the gas utility or emergency services. Stop the diagnostic.',
        'If they say the smell has passed and they are outside or in fresh air, ask when they noticed it and whether anyone is still inside.',
        'Only if they confirm the smell is gone: ask to see the thermostat from a normal standing distance, then the closed furnace from several feet back.',
        'Do not ask them to open a panel, check a gas valve, or hunt for the leak.',
      ],
      camera: [
        'If the smell is present now, do not ask for any equipment shot. End the diagnostic and tell them to leave.',
        'If and only if they say the smell is gone: capture label "Thermostat" from a standing distance.',
        'If and only if they say the smell is gone: capture label "Furnace, panel closed" from several feet back. Do not move closer to sniff or inspect fittings.',
      ],
      shots: [THERMOSTAT, FURNACE],
    },
    intake,
  );
}

function burningPlan(intake: Intake): HvacCallPlan {
  return plan(
    {
      key: 'burning',
      unsure: false,
      safetyFirst: true,
      banner: 'Burning smell — panel stays closed',
      problemLine: 'they reported a burning smell',
      opening: 'stay a few feet back from the furnace. Keep the panel closed, and show the thermostat. Do not open the panel or touch a fuse',
      greetingFocus: 'they reported a burning smell. This is an electrical safety call. The panel stays closed. Do not ask them to inspect wiring, a fuse, or the control board.',
      questions: [
        'Ask whether there is smoke, sparks, or a burning smell right now. If yes, tell them to leave and call emergency services.',
        'If the smell has faded and there is no smoke, ask when they noticed it and whether a breaker tripped.',
        'Ask them to show the thermostat, then the closed furnace from a few feet back.',
        'Ask how cold or hot the house is and whether anyone vulnerable is home. Do not ask them to replace or test anything.',
      ],
      camera: [
        'Capture label "Thermostat": the screen only. Do not have them pull the thermostat off the wall.',
        'Capture label "Furnace, panel closed": the cabinet from a few feet back. Explicitly tell them not to open it.',
        'Capture label "Error light or code" only if a light is already visible without opening anything.',
      ],
      shots: [THERMOSTAT, FURNACE, ERROR_LIGHT],
    },
    intake,
  );
}

function leakPlan(ctx: Ctx): HvacCallPlan {
  return plan(
    {
      key: 'leak',
      unsure: false,
      safetyFirst: false,
      banner: 'Water — show the wet spot, then the unit, panel closed',
      problemLine: 'there is a water leak or a puddle by the equipment',
      opening: 'show the puddle or the wet spot first, then the unit it is coming from, without opening any panel',
      greetingFocus: 'they have water or a puddle at the equipment. Start on the water, then the indoor unit and the drain area. Do not open panels.',
      questions: [
        'Ask where the water is and whether it is actively dripping or a standing puddle.',
        'Ask whether it is near the indoor furnace or air handler, the outdoor unit, or a ceiling.',
        'Ask about a musty smell and when the filter was changed, if they have not already said.',
        'Ask them not to mop it into electrical parts and not to open the cabinet.',
      ],
      camera: [
        'Capture label "Water": the puddle or the active drip.',
        'Capture label "Furnace, panel closed": the indoor unit above or beside the water. Panel stays closed.',
        'Capture label "Copper lines": the lines and any wet insulation, from outside the cabinet.',
        'Capture label "Filter": only if it slides out with no tools.',
        'Capture label "Outdoor unit": only if the water is at the outdoor unit.',
      ],
      shots: [
        { label: 'Water', pattern: /water|puddle|leak|drip/i },
        FURNACE,
        LINES,
        FILTER,
      ],
    },
    ctx.intake,
  );
}

function mustyPlan(intake: Intake): HvacCallPlan {
  return plan(
    {
      key: 'musty',
      unsure: false,
      safetyFirst: false,
      banner: 'Musty air — filter, vents, and the indoor unit',
      problemLine: 'the air smells musty',
      opening: 'show a supply vent, then the filter if it slides out, then the indoor unit with the panel closed',
      greetingFocus: 'they smell musty air. Look at a vent, the filter, and the indoor unit for standing water. Do not open the coil panel.',
      questions: [
        'Ask whether the smell is at the vents, near the unit, or through the whole house.',
        'Ask when the filter was changed and whether they see water under the unit.',
        'Ask if the cooling has been weak, which often goes with a dirty coil or a blocked drain.',
      ],
      camera: [
        'Capture label "Supply vent": a vent they say smells musty.',
        'Capture label "Filter": the filter, no tools.',
        'Capture label "Furnace, panel closed": the indoor cabinet and the floor under it.',
        'Capture label "Thermostat": the mode, so we know if it has been running in Cool.',
      ],
      shots: [VENT, FILTER, FURNACE, THERMOSTAT],
    },
    intake,
  );
}

function airflowPlan(ctx: Ctx): HvacCallPlan {
  const blank = /blank|will not respond|won't respond/i.test(ctx.text);
  return plan(
    {
      key: blank ? 'airflow-stat' : 'airflow',
      unsure: false,
      safetyFirst: false,
      banner: blank ? 'Thermostat — show the screen, then a vent and the filter' : 'Airflow — thermostat fan setting, a vent, the return, and the filter',
      problemLine: blank ? 'the thermostat is blank or will not respond' : 'airflow or the room-to-room temperatures are off',
      opening: blank
        ? 'show the thermostat screen, including a blank display or any message, and do not pull it off the wall'
        : 'show the thermostat, including whether the fan is set to Auto or On',
      greetingFocus: blank
        ? 'the thermostat itself is the problem. Start on the thermostat screen, then one vent and the filter. Do not begin at the outdoor condenser.'
        : 'airflow is the problem. Start on the thermostat fan setting, a weak vent, the return, and the filter.',
      questions: [
        blank
          ? 'Ask whether the screen is dark, frozen, or showing a message, and whether other rooms still have heat or cool.'
          : 'Ask which rooms are weak or uncomfortable, and whether the fan is On or Auto. Use the fan answer they already gave.',
        'Ask them to show one supply vent in a problem room and say if air is moving.',
        'Ask them to show the return grille and the filter. No tools, no panel.',
        'Ask whether this happens in heat, cool, or both.',
      ],
      camera: [
        'Capture label "Thermostat": the whole screen, including fan Auto or On, or the blank display.',
        'Capture label "Supply vent": a vent in the room they say is wrong.',
        'Capture label "Filter": the filter or a clearly blocked return.',
        'Capture label "Furnace, panel closed": the indoor unit, panel closed, in case the blower door is ajar.',
      ],
      shots: [THERMOSTAT, VENT, FILTER, FURNACE],
    },
    ctx.intake,
  );
}

function maintenancePlan(ctx: Ctx): HvacCallPlan {
  const replace = /replacement|older|second opinion/i.test(ctx.goal + '\n' + ctx.text);
  return plan(
    {
      key: replace ? 'replace' : 'tuneup',
      unsure: false,
      safetyFirst: false,
      banner: replace ? 'Replacement quote — data plate, both units, and the access path' : 'Tune-up — indoor unit, data plate, filter, and outdoor unit',
      problemLine: replace ? 'they want a replacement quote' : 'they want maintenance or a tune-up quote',
      opening: replace
        ? 'show the model and serial sticker on the indoor unit, held steady so the characters can be read'
        : 'show the indoor furnace or air handler from the front, panel closed, then the data plate',
      greetingFocus: replace
        ? 'they want a replacement quote. Prioritize the data plate, the age, both units, and the walkway a crew would use. Do not diagnose a failure they did not report.'
        : 'they want a tune-up or maintenance quote. Show the indoor unit, the data plate, the filter, and the outdoor unit.',
      questions: [
        'Confirm what they want quoted: tune-up, replacement, or a second opinion. They may already have answered this.',
        'Ask the brand and approximate age if the sticker is readable, and read the model back in short groups.',
        'Ask whether anything is also failing right now. If they describe a real symptom, follow that symptom after the plate and the wide shots.',
        'Ask how a technician gets to the indoor unit and the outdoor unit: gate, pets, which side of the house.',
      ],
      camera: [
        'Capture label "Data plate": the model and serial sticker, filled with the frame and held still.',
        'Capture label "Furnace, panel closed": a wide shot of the indoor equipment.',
        'Capture label "Outdoor unit": a wide shot of the outdoor unit and the clearance around it. No ladders.',
        'Capture label "Filter": the filter if it slides out.',
        'Capture label "Access path": the walkway, gate, or stairs a technician would use.',
        'Capture label "Thermostat": a quick shot so the quote knows the control.',
      ],
      shots: [PLATE, FURNACE, OUTDOOR, FILTER, ACCESS, THERMOSTAT],
    },
    ctx.intake,
  );
}

function unsurePlan(ctx: Ctx): HvacCallPlan {
  return plan(
    {
      key: 'unsure',
      unsure: true,
      safetyFirst: false,
      banner: 'Not sure — thermostat, access path, indoor unit, outdoor unit',
      problemLine: 'they are not sure what is wrong',
      opening: 'point the camera at the thermostat so I can see the mode and both temperatures. Then we will walk the access path, the furnace or air handler, and the outdoor unit',
      greetingFocus: 'they are not sure what is wrong, so you will run a normal HVAC quote walkthrough: thermostat, the access path, the furnace or air handler, the filter, the data plate, and the outdoor unit. Do not pretend you already know the failed part.',
      questions: [
        'Ask what they have noticed, even a small change in comfort, noise, smell, or the bill. Skip it if they already wrote that down.',
        'Ask whether it shows up in heating, cooling, airflow, or none of those yet. Use the answer they already picked.',
        'Ask what kind of system it is and about how old it looks, if they are not sure from the form.',
        'Ask when the filter was last changed.',
        'Ask about water, ice, odd smells, or a blinking light. If they report gas, smoke, or sparking, stop and have them leave.',
        'Ask how urgent it feels and whether anyone in the house is sensitive to the temperature.',
        'Ask how a technician reaches the indoor unit and the outdoor unit: gate, pets, parking, which door.',
      ],
      camera: [
        'Capture label "Thermostat": mode, set point, room temperature, and any error.',
        'Capture label "Access path": the walkway, gate, or stairs to the equipment, including anything a tech should know about pets or a locked gate.',
        'Capture label "Furnace or air handler": the indoor furnace or air handler, whichever is in the house. Panel stays closed.',
        'Capture label "Filter": the filter if it slides out with no tools.',
        'Capture label "Data plate": the model and serial sticker, held steady.',
        'Capture label "Outdoor unit": the outdoor condenser or heat pump from the ground, fan and clearance. No ladders.',
        'If they point out a spot that looks wrong, capture that too with a clear label. Do not invent a diagnosis.',
      ],
      shots: [THERMOSTAT, ACCESS, INDOOR_UNIT, FILTER, PLATE, OUTDOOR],
    },
    ctx.intake,
  );
}

function withAreaHint(base: HvacCallPlan, ctx: Ctx): HvacCallPlan {
  if (!base.unsure) return base;
  const area = ctx.area;
  if (!area || area === NOT_SURE || area === 'Nothing specific yet') return base;
  return {
    ...base,
    greetingFocus: base.greetingFocus + ` They mentioned "${area}". Still complete every step of the quote walkthrough, and spend extra time on that area if the camera supports it.`,
    questions: [`They said "${area}" but they are not sure of the cause. Acknowledge it, then continue the full walkthrough rather than skipping ahead.`, ...base.questions],
  };
}

/** The live call plan for this homeowner. Specific symptoms win over the "not sure" category. */
export function hvacCallPlan(intake: Intake | null | undefined): HvacCallPlan | null {
  if (!intake) return null;
  const ctx = ctxOf(intake);
  if (!ctx.text.trim() && !ctx.category) return null;
  const blob = ctx.text;

  if (has(blob, /gas smell|rotten egg|rotten-egg/i)) return gasPlan(intake);
  if (has(blob, /burning smell|electrical smell/i)) return burningPlan(intake);
  if (has(blob, /water leak|puddle|active leak/i)) return leakPlan(ctx);
  if (has(blob, /musty/i)) return mustyPlan(intake);
  if (has(blob, /banging|rattling|squealing|squeal/i)) return noisePlan(ctx);
  if (has(blob, /blowing warm|warm air/i)) return coolingPlan(ctx, 'warm');
  if (has(blob, /ice on the lines|ice\b/i)) return coolingPlan(ctx, 'ice');
  if (has(blob, /will not start|won't start|no cool air/i)) return coolingPlan(ctx, 'dead');
  if (has(blob, /cools, then|then shuts off/i) && /cool/i.test(ctx.category + blob)) return coolingPlan(ctx, 'short');
  if (has(blob, /not cooling|never quite cool/i)) return coolingPlan(ctx, 'weak');
  if (has(blob, /no heat|not heating/i)) return heatingPlan(ctx, 'none');
  if (has(blob, /blowing cold|not warm|cold air/i)) return heatingPlan(ctx, 'cold');
  if (has(blob, /heat starts/i)) return heatingPlan(ctx, 'short');
  if (has(blob, /rooms stay cold|some rooms stay cold/i)) return heatingPlan(ctx, 'rooms');
  if (has(blob, /calls for heat and nothing/i)) return heatingPlan(ctx, 'dead');
  if (has(blob, /blank or will not respond|weak airflow|fan never stops|hotter or colder/i)) return airflowPlan(ctx);
  if (has(blob, /tune-up|replacement quote|maintenance plan|second opinion/i) || ctx.category === 'Maintenance or replacement quote') {
    return maintenancePlan(ctx);
  }

  if (ctx.category === 'Heating') return heatingPlan(ctx, 'general');
  if (ctx.category === 'Cooling / AC') return coolingPlan(ctx, 'general');
  if (ctx.category === 'Airflow / Thermostat') return airflowPlan(ctx);
  if (ctx.category === 'Strange noise, smell, or leak') return noisePlan(ctx);
  if (ctx.category === "I'm not sure what's wrong" || has(blob, /not sure what/i)) return withAreaHint(unsurePlan(ctx), ctx);
  if (intake.problem.trim()) return withAreaHint(unsurePlan(ctx), ctx);
  return null;
}

export function hvacPlanText(plan: HvacCallPlan): string {
  return [
    "THIS CALL'S PROBLEM — follow this instead of a generic HVAC script.",
    plan.unsure
      ? 'The homeowner is not sure what is wrong. Do not guess a failed part. Run the standard contractor quote walkthrough below, in this order: thermostat, access path, furnace or air handler, filter, data plate, outdoor unit.'
      : `The homeowner's problem is specific: ${plan.problemLine}. Stay on that problem. Do not tour unrelated equipment until these shots are done or they say they cannot take them.`,
    'Opening camera move: ' + plan.opening,
    'Ask these one at a time. Skip any fact already written in the pre-call survey:',
    ...plan.questions.map((question, index) => `${index + 1}. ${question}`),
    'Guide the camera in this order. When a view is clear, confirm what you actually see and call capture_clear_shot once with the label given:',
    ...plan.camera.map((step, index) => `${index + 1}. ${step}`),
    'If the camera contradicts the survey, say what you see and follow the evidence.',
    'The general intake notes elsewhere in these instructions are only for a new problem they reveal on the call. They do not replace this camera order.',
    plan.safetyFirst
      ? 'Safety comes before every shot. If a gas smell, smoke, or sparking is happening now, tell them to leave and contact the gas utility or emergency services, and stop the diagnostic.'
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function shotsForCall(mode: Mode, intake: Intake | null | undefined): MissedShot[] {
  if (mode === 'hvac') {
    const planForCall = hvacCallPlan(intake);
    if (planForCall) return planForCall.shots;
  }
  return requiredShots(mode);
}

export function missedForCall(mode: Mode, intake: Intake | null | undefined, labels: string[]): string[] {
  const blob = labels.join(' | ');
  return shotsForCall(mode, intake)
    .filter((shot) => !shot.pattern.test(blob))
    .map((shot) => shot.label);
}

export function isGasConcern(draft: HvacDraft): boolean {
  return /gas smell|rotten egg/i.test(draft.symptom + ' ' + (draft.answers.noticed || ''));
}
