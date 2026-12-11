import type { TranscriptLine, VisualBrief } from '../shared/types';

const hour = 60 * 60 * 1000;

export type SampleSeed = {
  brief: Omit<VisualBrief, 'snapshots' | 'hasRecording' | 'recordingUrl'>;
  frames: { label: string; file: string }[];
};

export function sampleSeeds(now = Date.now()): SampleSeed[] {
  const elenaAt = now - 42 * 60 * 1000;
  const chrisAt = now - 5 * hour;
  const elenaTranscript: TranscriptLine[] = [
    {
      role: 'assistant',
      text: 'Please fill the frame with your thermostat screen. This is visual dispatch, not a price quote.',
      at: elenaAt,
    },
    {
      role: 'user',
      text: 'It says E5 and the house is not cooling. The outdoor unit is running. I can see a little ice on the copper line. No gas smell.',
      at: elenaAt + 40_000,
    },
    {
      role: 'assistant',
      text: 'Hold still on the data plate. Do not open any panels.',
      at: elenaAt + 70_000,
    },
    {
      role: 'user',
      text: 'The plate says Fieldline, model FL-36ACC-003, serial 3421E18920.',
      at: elenaAt + 95_000,
    },
  ];
  const chrisTranscript: TranscriptLine[] = [
    {
      role: 'assistant',
      text: 'Start at the front driver-side corner. This walkaround is estimate prep, not a binding quote.',
      at: chrisAt,
    },
    {
      role: 'user',
      text: 'There is a dent on the driver door, about the size of my palm. The paint is not cracked. The car is silver. Nothing else looks hit.',
      at: chrisAt + 50_000,
    },
    {
      role: 'user',
      text: 'The VIN on the door jamb is 1HGCM82633A004352.',
      at: chrisAt + 80_000,
    },
  ];

  return [
    {
      brief: {
        id: 'sample-hvac-elena',
        mode: 'hvac',
        createdAt: elenaAt,
        customerName: 'Elena Ward',
        customerPhone: '(555) 014-2281',
        urgency: 'urgent',
        status: 'new',
        headline: 'Not cooling · code E5 · Fieldline',
        summary:
          'Elena Ward reported a cooling complaint. The thermostat shows E5, the outdoor unit is running, and a thin line of ice is visible on the copper line. She did not report a gas odor. The data plate in frame reads Fieldline model FL-36ACC-003, serial 3421E18920. A technician should confirm airflow and the plate on site. This is not a binding quote.',
        fields: {
          brand: 'Fieldline',
          model: 'FL-36ACC-003',
          serial: '3421E18920',
          equipmentType: 'Condenser',
          issueType: 'Not cooling',
          errorCode: 'E5',
          symptoms: 'Thermostat shows E5, house is not cooling, light ice on the copper line. No gas smell.',
          leakOrIce: 'Light ice on the suction line',
        },
        prepNotes:
          'Stage a cooling diagnostic. Have the technician confirm airflow and read the data plate on site before ordering parts. Ice on the line is a technician finding — no refrigerant handling was discussed with the caller. No price was quoted. This is not a binding quote.',
        transcript: elenaTranscript,
        source: 'sample',
        structuredBy: 'sample',
        stage: 'new_call',
        address: '',
        assignedTech: '',
        scheduledAt: null,
        internalNotes: '',
        activity: [],
        quote: null,
        safetyAlerts: [],
      },
      frames: [
        { label: 'Thermostat', file: 'hvac-thermostat.jpg' },
        { label: 'Outdoor unit', file: 'hvac-condenser.jpg' },
        { label: 'Data plate', file: 'hvac-plate.jpg' },
      ],
    },
    {
      brief: {
        id: 'sample-auto-chris',
        mode: 'auto-body',
        createdAt: chrisAt,
        customerName: 'Chris Dalton',
        customerPhone: '(555) 017-9044',
        urgency: 'standard',
        status: 'new',
        headline: 'Driver door · Dent',
        summary:
          'Chris Dalton filmed a walkaround of a silver sedan. The driver door has a palm-sized dent and the paint looks unbroken in the frames. No other panel was called out. The door-jamb VIN reads 1HGCM82633A004352. The shop can prep an estimate from these frames. This is not a binding quote.',
        fields: {
          make: '',
          model: '',
          year: '',
          color: 'Silver',
          vin: '1HGCM82633A004352',
          affectedPanels: 'Driver door',
          damageTypes: 'Dent',
          interiorNotes: 'No interior damage shown',
        },
        prepNotes:
          'Estimate prep only. Panel: driver door. Damage: dent, paint appears unbroken in the frames. Confirm metal stretch on site before promising a repair method. VIN captured: 1HGCM82633A004352. No price was given on the call. This is not a binding quote.',
        transcript: chrisTranscript,
        source: 'sample',
        structuredBy: 'sample',
        stage: 'new_call',
        address: '',
        assignedTech: '',
        scheduledAt: null,
        internalNotes: '',
        activity: [],
        quote: null,
        safetyAlerts: [],
      },
      frames: [
        { label: 'Damage close-up', file: 'auto-door.jpg' },
        { label: 'VIN sticker', file: 'auto-vin.jpg' },
      ],
    },
  ];
}
