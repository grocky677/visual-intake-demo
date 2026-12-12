import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActivityEvent, JobQuote } from '../shared/crm';
import { analyzeDeterministic } from './analyze';
import { CATALOG_VERSION, mathAudit, priceQuote, rateCardFor } from '../shared/pricing';
import type { TranscriptLine, VisualBrief } from '../shared/types';

export type DemoSeed = Omit<VisualBrief, 'snapshots' | 'hasRecording' | 'recordingUrl'> & {
  snapshots: { label: string; base64: string }[];
};

function fixturesDir(): string {
  const fromCwd = path.join(process.cwd(), 'server', 'fixtures');
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
}

function shot(file: string): string {
  const full = path.join(fixturesDir(), file);
  if (!fs.existsSync(full)) return '';
  return fs.readFileSync(full).toString('base64');
}

function event(id: string, at: number, actor: string, kind: ActivityEvent['kind'], message: string): ActivityEvent {
  return { id, at, actor, kind, message };
}

function quoteFrom(brief: VisualBrief, businessName: string, at: number): JobQuote {
  const analysis = analyzeDeterministic(brief, businessName);
  const card = rateCardFor(brief.mode);
  const priced = priceQuote(analysis.lines, card, {
    taxRateBps: analysis.taxRateBps,
    creditDiagnosticFee: analysis.creditDiagnosticFee,
  });
  return {
    id: `quote-${brief.id}`,
    createdAt: at,
    updatedAt: at,
    source: 'deterministic',
    model: analysis.model,
    approvalStatus: 'pending',
    approverName: '',
    approvedAt: null,
    rejectedAt: null,
    rejectionReason: '',
    creditDiagnosticFee: analysis.creditDiagnosticFee,
    taxRateBps: analysis.taxRateBps,
    scope: analysis.scope,
    customer: analysis.customer,
    lines: analysis.lines,
    priced,
    catalogVersion: CATALOG_VERSION,
    mathAudit: mathAudit(priced, at),
  };
}

export function demoSeeds(now = Date.now(), businessName = 'Northline Service Co.'): DemoSeed[] {
  const fuseAt = now - 3 * 60 * 60 * 1000;
  const autoAt = now - 26 * 60 * 60 * 1000;
  const capAt = now - 4 * 24 * 60 * 60 * 1000;
  const fuseTranscript: TranscriptLine[] = [
    { role: 'assistant', text: 'This is a visual visit, not a price quote. If you smell gas, leave and call the gas utility.', at: fuseAt },
    {
      role: 'user',
      text: 'The house has no heat since early afternoon. It is 54 degrees inside and the kids are home. The thermostat is set to heat at 70. The blower does not start. There was a burnt smell by the furnace. I can see a black 3A fuse and scorch marks on the control board. My husband replaced the thermostat last weekend. The breaker is on. No gas smell and no smoke.',
      at: fuseAt + 40_000,
    },
  ];
  const autoTranscript: TranscriptLine[] = [
    { role: 'assistant', text: 'Walk the damage in the light. This is estimate prep, not a binding quote.', at: autoAt },
    {
      role: 'user',
      text: 'Silver 2018 Honda Accord. Scrape across the front bumper and the driver fender. Paint is scratched but I do not see a dent the size of a fist. No airbag light. VIN on the door jamb is 1HGCV1F34JA000111.',
      at: autoAt + 30_000,
    },
  ];
  const capTranscript: TranscriptLine[] = [
    { role: 'assistant', text: 'Show the outdoor unit. Do not open the electrical panel.', at: capAt },
    {
      role: 'user',
      text: 'The house is not cooling. The outdoor unit hums and the fan is not spinning. The capacitor on the side looks swollen. No burnt smell. Thermostat is set to cool.',
      at: capAt + 25_000,
    },
  ];

  const fuseBrief: VisualBrief = {
    id: 'demo-hvac-fuse',
    mode: 'hvac',
    createdAt: fuseAt,
    customerName: 'Maria Tran',
    customerPhone: '(716) 555-0142',
    urgency: 'urgent',
    status: 'reviewed',
    headline: 'No heat · burnt 3A fuse',
    summary:
      'Maria Tran has no heat, 54°F inside, and children at home. The blower does not start. She reported a burnt smell, a blackened 3A fuse, and scorch on the control board after a thermostat was replaced last weekend. No gas smell. On-site verification is required.',
    fields: {
      brand: 'Goodman',
      model: 'GMSS96',
      serial: 'partial / glare',
      equipmentType: 'Gas furnace',
      issueType: 'No heat · burnt fuse',
      errorCode: '',
      symptoms: 'No heat, blower dead, burnt smell, scorch at the fuse. Thermostat replaced last weekend.',
      leakOrIce: 'None reported',
      'Pre-call: What is wrong': 'Furnace will not blow heat and there is a burnt smell',
      'Pre-call: How long': 'Just started today',
      'Pre-call: System type': 'Furnace',
      'Pre-call: Brand and about how old': 'Goodman, about 8 years',
    },
    prepNotes: 'Electrical safety visit. Lockout/tagout before the board. Confirm the fuse and the thermostat wiring on site.',
    transcript: fuseTranscript,
    source: 'sample',
    structuredBy: 'sample',
    snapshots: [
      { index: 0, label: 'Thermostat', url: '' },
      { index: 1, label: 'Data plate', url: '' },
      { index: 2, label: 'Outdoor unit', url: '' },
    ],
    hasRecording: false,
    recordingUrl: '',
    stage: 'pending_approval',
    address: '418 Main St, Niagara Falls, NY',
    assignedTech: '',
    scheduledAt: null,
    internalNotes: 'Children in the house. Do not hand the customer a fuse to try.',
    activity: [],
    quote: null,
    safetyAlerts: [],
  };
  const autoBrief: VisualBrief = {
    id: 'demo-auto-scrape',
    mode: 'auto-body',
    createdAt: autoAt,
    customerName: 'Andre Pell',
    customerPhone: '(716) 555-0190',
    urgency: 'standard',
    status: 'quoted',
    headline: 'Bumper and fender scrape',
    summary:
      'Andre Pell showed a scrape across the front bumper and driver fender of a silver 2018 Honda Accord. Paint is broken in the frames. No airbag light. VIN captured. Metal stretch is not confirmed until the stall.',
    fields: {
      make: 'Honda',
      model: 'Accord',
      year: '2018',
      color: 'Silver',
      vin: '1HGCV1F34JA000111',
      affectedPanels: 'Front bumper and driver fender',
      damageTypes: 'Scrape',
      interiorNotes: 'No interior damage shown',
      'Pre-call: What is wrong': 'Scrape on the bumper and fender from a parking lot post',
      'Pre-call: How long': 'A few days',
      'Pre-call: Vehicle (year, make, model)': '2018 Honda Accord',
      'Pre-call: Paying with': 'Out of pocket',
    },
    prepNotes: 'Estimate prep. Confirm paint depth before sanding. Stop if a sensor or lamp is broken.',
    transcript: autoTranscript,
    source: 'sample',
    structuredBy: 'sample',
    snapshots: [
      { index: 0, label: 'Damage close-up', url: '' },
      { index: 1, label: 'VIN sticker', url: '' },
    ],
    hasRecording: false,
    recordingUrl: '',
    stage: 'estimate_approved',
    address: '90 Portage Rd, Niagara Falls, NY',
    assignedTech: 'Alex Romero',
    scheduledAt: null,
    internalNotes: 'Out of pocket. Customer wants it before a weekend trip.',
    activity: [],
    quote: null,
    safetyAlerts: [],
  };
  const capBrief: VisualBrief = {
    id: 'demo-hvac-capacitor',
    mode: 'hvac',
    createdAt: capAt,
    customerName: 'Priya Shah',
    customerPhone: '(716) 555-0166',
    urgency: 'standard',
    status: 'booked',
    headline: 'Not cooling · humming condenser',
    summary:
      'Priya Shah’s outdoor unit hums and the fan does not spin. She described a swollen capacitor. No burnt smell. Cooling is out, and the visit is a capacitor test and replacement if the meter confirms it.',
    fields: {
      brand: 'Carrier',
      model: '24ACC636A003',
      serial: '3421E18920',
      equipmentType: 'Condenser',
      issueType: 'Not cooling',
      errorCode: '',
      symptoms: 'Outdoor unit hums, fan not spinning, capacitor looks swollen.',
      leakOrIce: 'None reported',
      'Pre-call: What is wrong': 'AC hums outside and the house is not cooling',
      'Pre-call: How long': 'A few days',
      'Pre-call: System type': 'Central AC',
      'Pre-call: Brand and about how old': 'Carrier, about 10 years',
    },
    prepNotes: 'Discharge the capacitor after lockout. Do not add refrigerant on this ticket.',
    transcript: capTranscript,
    source: 'sample',
    structuredBy: 'sample',
    snapshots: [
      { index: 0, label: 'Thermostat', url: '' },
      { index: 1, label: 'Outdoor unit', url: '' },
      { index: 2, label: 'Data plate', url: '' },
    ],
    hasRecording: false,
    recordingUrl: '',
    stage: 'accepted',
    address: '22 Willow Ave, Lewiston, NY',
    assignedTech: 'Alex Romero',
    scheduledAt: now + 20 * 60 * 60 * 1000,
    internalNotes: 'Customer accepted by text. Gate code is on the work order in the truck book.',
    activity: [],
    quote: null,
    safetyAlerts: [],
  };

  const fuseQuote = quoteFrom(fuseBrief, businessName, fuseAt + 60_000);
  const autoQuote = quoteFrom(autoBrief, businessName, autoAt + 90_000);
  autoQuote.approvalStatus = 'approved';
  autoQuote.approverName = 'Jordan Hale';
  autoQuote.approvedAt = autoAt + 3 * 60 * 60 * 1000;
  autoQuote.updatedAt = autoQuote.approvedAt;
  const capQuote = quoteFrom(capBrief, businessName, capAt + 120_000);
  capQuote.approvalStatus = 'approved';
  capQuote.approverName = 'Jordan Hale';
  capQuote.approvedAt = capAt + 5 * 60 * 60 * 1000;
  capQuote.updatedAt = capAt + 6 * 60 * 60 * 1000;

  fuseBrief.activity = [
    event('fuse-created', fuseAt, 'System', 'created', 'Call saved from the visual intake.'),
    event('fuse-quote', fuseAt + 60_000, 'Quoting', 'quote', 'Scope of work and estimate drafted. Waiting on boss approval.'),
  ];
  autoBrief.activity = [
    event('auto-created', autoAt, 'System', 'created', 'Call saved from the visual intake.'),
    event('auto-quote', autoAt + 90_000, 'Quoting', 'quote', 'Scope of work and estimate drafted.'),
    event('auto-approved', autoQuote.approvedAt ?? autoAt, 'Jordan Hale', 'approved', 'Estimate approved.'),
  ];
  capBrief.activity = [
    event('cap-created', capAt, 'System', 'created', 'Call saved from the visual intake.'),
    event('cap-quote', capAt + 120_000, 'Quoting', 'quote', 'Scope of work and estimate drafted.'),
    event('cap-approved', capQuote.approvedAt ?? capAt, 'Jordan Hale', 'approved', 'Estimate approved.'),
    event('cap-sent', capAt + 5.5 * 60 * 60 * 1000, 'Jordan Hale', 'sent', 'Estimate marked sent to the customer.'),
    event('cap-yes', capAt + 6 * 60 * 60 * 1000, 'Priya Shah', 'accepted', 'Customer accepted the estimate.'),
  ];

  const frames = (brief: VisualBrief, files: { label: string; file: string }[]): DemoSeed => ({
    ...brief,
    quote: brief.id === fuseBrief.id ? fuseQuote : brief.id === autoBrief.id ? autoQuote : capQuote,
    snapshots: files.map((frame) => ({ label: frame.label, base64: shot(frame.file) })).filter((frame) => frame.base64),
  });

  return [
    frames(fuseBrief, [
      { label: 'Thermostat', file: 'hvac-thermostat.jpg' },
      { label: 'Data plate', file: 'hvac-plate.jpg' },
      { label: 'Outdoor unit', file: 'hvac-condenser.jpg' },
    ]),
    frames(autoBrief, [
      { label: 'Damage close-up', file: 'auto-door.jpg' },
      { label: 'VIN sticker', file: 'auto-vin.jpg' },
    ]),
    frames(capBrief, [
      { label: 'Thermostat', file: 'hvac-thermostat.jpg' },
      { label: 'Outdoor unit', file: 'hvac-condenser.jpg' },
      { label: 'Data plate', file: 'hvac-plate.jpg' },
    ]),
  ];
}
