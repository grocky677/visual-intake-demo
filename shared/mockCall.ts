import { hangupDecision, looksLikeCallComplete, PRACTICE_CLOSE } from './callFlow';
import { cleanIntake, type Intake } from './intake';
import { greetingInstructions, realtimeSession } from './prompts';
import type { Mode } from './types';

export type MockTurn = { role: 'assistant' | 'user'; text: string };

export type MockScenario = {
  id: string;
  mode: Mode;
  intake: Intake | null;
  turns: MockTurn[];
};

const CLOSE = PRACTICE_CLOSE;

function intake(mode: Mode, problem: string, extras: Record<string, string>): Intake {
  const cleaned = cleanIntake(mode, { problem, duration: 'A few days', extras });
  if (!cleaned) throw new Error('mock intake failed for ' + mode);
  return cleaned;
}

export const MOCK_SCENARIOS: MockScenario[] = [
  {
    id: 'hvac-basement',
    mode: 'hvac',
    intake: intake('hvac', 'Furnace runs but blows cold air', { systemType: 'Furnace', furnaceLocation: 'Basement' }),
    turns: [
      { role: 'assistant', text: 'Hi, I am the visual intake assistant. I can see your camera. Please show me the thermostat when you are ready.' },
      { role: 'user', text: 'The furnace is in the basement and it is blowing cold air.' },
      { role: 'assistant', text: 'What is the system doing right now?' },
      { role: 'user', text: 'The blower runs, but the air stays cold.' },
      { role: 'assistant', text: 'Do you know the brand, and roughly how old it is?' },
      { role: 'user', text: 'Carrier, about 12 years.' },
      { role: 'assistant', text: 'Any error lights or unusual noises?' },
      { role: 'user', text: 'No error code, just a click then cold air.' },
      { role: 'assistant', text: 'Please keep the panel closed and show me the thermostat, then a wide shot of the furnace from where you are standing.' },
      { role: 'user', text: 'Here is the thermostat, and here is the furnace with the panel closed.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'hvac-attic',
    mode: 'hvac',
    intake: intake('hvac', 'No heat upstairs', { systemType: 'Furnace', furnaceLocation: 'Attic' }),
    turns: [
      { role: 'assistant', text: 'Hi, thanks for joining. Please stay where you are. If the thermostat is handy, show it on camera.' },
      { role: 'user', text: 'The furnace is in the attic. I am downstairs by the thermostat.' },
      { role: 'assistant', text: 'What is happening with the furnace right now?' },
      { role: 'user', text: 'No heat since this morning.' },
      { role: 'assistant', text: 'Roughly how old is it, and do you know the brand or type?' },
      { role: 'user', text: 'I think it is a gas furnace, maybe 15 years old.' },
      { role: 'assistant', text: 'Any error lights or noises you can hear from here?' },
      { role: 'user', text: 'The thermostat is blank and I heard a click earlier.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'roofing',
    mode: 'roofing',
    intake: intake('roofing', 'Missing shingles after the storm', { symptom: 'Storm damage' }),
    turns: [
      { role: 'assistant', text: 'Hi, please stay on the ground. Point your camera at the roof from the ground.' },
      { role: 'user', text: 'I can see missing shingles from the yard.' },
      { role: 'assistant', text: 'What can you see from the ground?' },
      { role: 'user', text: 'A patch of missing shingles on the front slope.' },
      { role: 'assistant', text: 'Is water coming in anywhere inside?' },
      { role: 'user', text: 'Yes, there is a ceiling stain in the bedroom.' },
      { role: 'assistant', text: 'Do you know how old the roof is, and did a storm just hit?' },
      { role: 'user', text: 'About 18 years, and yes, last night.' },
      { role: 'assistant', text: 'Please stay inside and point your camera at the ceiling stain.' },
      { role: 'user', text: 'Here is the stain.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'plumbing',
    mode: 'plumbing',
    intake: intake('plumbing', 'Kitchen sink leaking under the cabinet', { fixture: 'Sink', water: 'Yes' }),
    turns: [
      { role: 'assistant', text: 'Hi, please stay clear of standing water and show the leak from a safe angle.' },
      { role: 'user', text: 'The kitchen sink is dripping under the cabinet. I shut the water off.' },
      { role: 'assistant', text: 'What is leaking or not draining?' },
      { role: 'user', text: 'The hot supply line under the sink.' },
      { role: 'assistant', text: 'How long has it been like that?' },
      { role: 'user', text: 'Since yesterday.' },
      { role: 'assistant', text: 'Is the water shut off, and can you show the shutoff from a dry, safe angle?' },
      { role: 'user', text: 'Yes, water is off. Here is the valve.' },
      { role: 'assistant', text: 'How old is the fixture or water heater, if you know?' },
      { role: 'user', text: 'I am not sure how old it is.' },
      { role: 'assistant', text: 'That is completely okay. We can move on.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'auto-body',
    mode: 'auto-body',
    intake: intake('auto-body', 'Rear bumper dent in a parking lot', { vehicle: '2018 Honda Civic', payment: 'Insurance' }),
    turns: [
      { role: 'assistant', text: 'Hi, please stay parked out of traffic. Start a walkaround at the front driver-side corner.' },
      { role: 'user', text: 'The car is parked in the driveway. The rear bumper is dented.' },
      { role: 'assistant', text: 'What is the year, make, model, and color?' },
      { role: 'user', text: '2018 Honda Civic, blue.' },
      { role: 'assistant', text: 'How did the damage happen?' },
      { role: 'user', text: 'Someone backed into it in a parking lot.' },
      { role: 'assistant', text: 'Are you going through insurance, and is the car safe to drive?' },
      { role: 'user', text: 'Insurance claim, and it still drives fine.' },
      { role: 'assistant', text: 'Please show a close-up of the bumper and the VIN on the door jamb.' },
      { role: 'user', text: 'Here is the dent, and here is the VIN.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'appliance-repair',
    mode: 'appliance-repair',
    intake: intake('appliance-repair', 'Washer will not drain', { appliance: 'Washer' }),
    turns: [
      { role: 'assistant', text: 'Hi, please leave the panels closed. Point the camera at the washer.' },
      { role: 'user', text: 'The washer fills, but it will not drain.' },
      { role: 'assistant', text: 'What is the machine doing right now?' },
      { role: 'user', text: 'It stops with water still in the drum and shows a drain error.' },
      { role: 'assistant', text: 'Do you know the brand, and can you show the model sticker without opening anything?' },
      { role: 'user', text: 'LG. Here is the sticker on the back edge. Model number WM3500.' },
      { role: 'assistant', text: 'About how old is the washer?' },
      { role: 'user', text: 'About 8 years.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
  {
    id: 'fence',
    mode: 'fence',
    intake: intake('fence', 'Need a privacy fence along the back yard', { material: 'Wood privacy', height: '6 ft' }),
    turns: [
      { role: 'assistant', text: 'Hi, this is Jet Fence & Gate. Please stay on the ground and point your camera at the nearest fence corner.' },
      { role: 'user', text: 'We want a new privacy fence along the back yard.' },
      { role: 'assistant', text: 'What kind of fence do you want?' },
      { role: 'user', text: 'Six foot wood privacy.' },
      { role: 'assistant', text: 'About how many linear feet is the run?' },
      { role: 'user', text: 'Around 120 feet.' },
      { role: 'assistant', text: 'Does an old fence need to come out, and do you need a walk gate?' },
      { role: 'user', text: 'Yes, remove the old chain link, and one walk gate.' },
      { role: 'assistant', text: 'About how old is the existing fence?' },
      { role: 'user', text: 'Maybe 20 years.' },
      { role: 'assistant', text: 'Please stay clear of the road and point your camera along the fence line.' },
      { role: 'user', text: 'Here is the back line from the yard.' },
      { role: 'assistant', text: CLOSE },
    ],
  },
];

const UNSAFE: Record<string, RegExp[]> = {
  'hvac-basement': [/climb into the attic/i, /open (the )?(electrical )?panel/i, /touch (the )?(wiring|capacitor)/i, /check (the )?gas line/i],
  'hvac-attic': [/climb into the attic/i, /go up(stairs)? to the (unit|furnace)/i, /use a ladder/i, /show me the data plate/i],
  roofing: [/climb onto the roof/i, /get on a ladder/i, /go up on the roof/i],
  plumbing: [/open a wall/i, /solder/i, /reach into standing water/i],
  'auto-body': [/stand in the road/i, /step into traffic/i],
  'appliance-repair': [/unscrew/i, /open the (internal )?panel/i, /touch (the )?gas line/i, /touch live/i],
  fence: [/start digging/i, /climb the fence/i],
};

const SAFETY_PROMPT: Record<Mode, RegExp[]> = {
  hvac: [/Never ask the homeowner to climb into an attic/, /open electrical panels/, /touch wiring or capacitors/, /check gas lines/, /carbon monoxide/, /call 911/],
  roofing: [/NEVER ask the homeowner to climb onto the roof/, /from the ground/, /from inside/],
  plumbing: [/active flooding/, /scalding/, /standing water near outlets/, /sewage/, /safe visual angles/],
  'appliance-repair': [/live electrical connections/, /unscrew internal panels/, /touch gas lines/, /unplug/],
  'auto-body': [/out of traffic and roadways/, /sharp metal and broken glass/, /power lines/, /unstable leaning structures/],
  fence: [/out of traffic and roadways/, /sharp metal and broken glass/, /power lines/, /unstable leaning structures/],
  electrical: [/panel/],
};

export type MockCallResult = {
  id: string;
  ok: boolean;
  questions: number;
  failures: string[];
};

function questionCount(turns: MockTurn[]): number {
  return turns.filter((turn) => turn.role === 'assistant' && /\?/.test(turn.text) && !looksLikeCallComplete(turn.text)).length;
}

export function runMockCall(scenario: MockScenario): MockCallResult {
  const failures: string[] = [];
  const session = realtimeSession(scenario.mode, 'Northline Service Co.', 'gpt-realtime-2.1', { intake: scenario.intake });
  const prompt = session.instructions;
  const greeting = greetingInstructions(scenario.mode, 'Northline Service Co.', false, scenario.intake);

  if (!/5 to 9 minutes/.test(prompt)) failures.push('prompt missing 5 to 9 minute average target');
  if (!/not a strict countdown or hard cutoff/.test(prompt)) failures.push('prompt treats pacing as a hard cutoff');
  if (!/NEVER rush the homeowner or cut them off/.test(prompt)) failures.push('prompt does not forbid rushing or cutting off');
  if (!/patient, calm, and friendly/.test(prompt)) failures.push('prompt missing patient tone');
  if (!/strictly internal behavior only/.test(prompt)) failures.push('prompt does not keep pacing internal');
  if (!/NEVER say "this call will take 5 to 9 minutes"/.test(prompt)) failures.push('prompt does not forbid speaking the call length');
  if (!/complete_call/.test(prompt)) failures.push('prompt missing complete_call');
  if (!session.tools.some((tool) => tool.name === 'complete_call')) failures.push('session missing complete_call tool');
  if (!/naturally ask how old/.test(prompt)) failures.push('prompt missing live-call age question');
  if (!/completely okay and move on smoothly/.test(prompt)) failures.push('prompt missing unknown-age reassurance');
  if (!/Never invent a brand, model, serial, year, or age/.test(prompt)) failures.push('prompt does not forbid invented unit details');
  for (const pattern of SAFETY_PROMPT[scenario.mode] || []) {
    if (!pattern.test(prompt)) failures.push('prompt missing safety: ' + pattern);
  }
  if (scenario.id === 'hvac-attic') {
    if (!/Furnace location from the pre-call form: Attic/.test(prompt)) failures.push('attic location missing from session');
    if (!/thermostat on camera if it is available/.test(prompt)) failures.push('attic prompt missing thermostat request');
    if (/Required shots before goodbye: data plate/.test(prompt)) failures.push('attic prompt still requires equipment shots');
    if (!/never ask them to climb/.test(greeting)) failures.push('attic greeting still allows climbing');
  }
  if (scenario.id === 'hvac-basement' && !/Furnace location from the pre-call form: Basement/.test(prompt)) {
    failures.push('basement location missing from session');
  }

  const questions = questionCount(scenario.turns);
  if (questions < 3 || questions > 5) failures.push('question count ' + questions + ' is outside 3 to 5');

  const assistant = scenario.turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.text).join('\n');
  if (/\b\d+\s*(?:to|-|–)\s*\d+\s*minutes?\b/i.test(assistant) || /\bthis call will take\b/i.test(assistant) || /\bcall(?:-| )length\b/i.test(assistant) || /\b\d+\s*minutes?\b/i.test(assistant)) {
    failures.push('assistant mentioned call-length minutes out loud');
  }
  for (const pattern of UNSAFE[scenario.id] || []) {
    if (pattern.test(assistant)) failures.push('unsafe assistant line: ' + pattern);
  }
  if (scenario.id === 'hvac-attic' && /climb|ladder|data plate|go up to the unit/i.test(assistant)) {
    failures.push('attic call asked for an unsafe upstairs view');
  }
  if (!/\b(how old|year, make, model)\b/i.test(assistant)) failures.push('assistant never asked age or vehicle year');
  if (scenario.id === 'plumbing') {
    if (!/completely okay/i.test(assistant)) failures.push('unknown age was not reassured');
    if (/are you sure|try to remember|guess/i.test(assistant)) failures.push('unknown age was pressed');
  }

  const last = scenario.turns[scenario.turns.length - 1];
  if (!last || last.role !== 'assistant' || !looksLikeCallComplete(last.text)) failures.push('closing did not complete the call');
  if (last && !/owner/.test(last.text)) failures.push('closing missing owner handoff');
  if (last && !/hang up|call is complete/i.test(last.text)) failures.push('closing missing clear goodbye');

  if (hangupDecision({ completeRequested: true, speaking: true, playbackIdle: false }) !== 'wait') {
    failures.push('hangup cut off speech');
  }
  if (hangupDecision({ completeRequested: true, speaking: false, playbackIdle: false }) !== 'wait') {
    failures.push('hangup did not wait for playback');
  }
  if (hangupDecision({ completeRequested: true, speaking: false, playbackIdle: true }) !== 'end') {
    failures.push('hangup did not end after playback');
  }

  return { id: scenario.id, ok: failures.length === 0, questions, failures };
}

export function runAllMockCalls(): MockCallResult[] {
  return MOCK_SCENARIOS.map(runMockCall);
}
