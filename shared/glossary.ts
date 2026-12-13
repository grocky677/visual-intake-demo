import type { Mode } from './types';

/** Trade terms for the live session, the transcriber, and the quoting prompt. No prices. */
export const HVAC_KEYTERMS = [
  'Carrier',
  'Trane',
  'Lennox',
  'Goodman',
  'Rheem',
  'York',
  'Bryant',
  'Daikin',
  'Mitsubishi',
  'American Standard',
  'SEER',
  'SEER2',
  'R-410A',
  'R-32',
  'R-22',
  'capacitor',
  'dual-run capacitor',
  'contactor',
  'compressor',
  'condenser',
  'evaporator',
  'TXV',
  'blower motor',
  'hot surface igniter',
  'flame sensor',
  'heat exchanger',
  'pressure switch',
  'condensate',
  'P-trap',
  'GFCI',
  'disconnect',
  'data plate',
  'air handler',
  'mini-split',
  'heat pump',
  'furnace',
  'thermostat',
  'error code',
  'short cycling',
] as const;

export const AUTO_KEYTERMS = [
  'bumper cover',
  'fender',
  'quarter panel',
  'hood',
  'rocker panel',
  'R&I',
  'R&R',
  'blend',
  'OEM',
  'aftermarket',
  'ADAS',
  'calibration',
  'clear coat',
  'paint transfer',
  'panel gap',
  'VIN',
  'door jamb',
  'dent',
  'crease',
  'scrape',
] as const;

export const TRADE_KEYTERMS = [...HVAC_KEYTERMS, ...AUTO_KEYTERMS];

const GLOSSARY_HEADER = 'Trades glossary. Use these words when you hear them. Do not invent a model number.';
const HVAC_GLOSSARY_BRANDS = 'HVAC brands: Carrier, Trane, Lennox, Goodman, Rheem, York, Bryant, Daikin, Mitsubishi, American Standard.';
const HVAC_GLOSSARY_PARTS = 'HVAC parts: SEER and SEER2 are efficiency ratings. R-410A, R-32, and R-22 are refrigerants. A capacitor (often a dual-run can) starts the compressor and the outdoor fan. A contactor is the relay that sends power to the condenser. The compressor pumps refrigerant. The condenser is the outdoor coil. The evaporator is the indoor coil. A TXV meters refrigerant. A blower motor moves air. An igniter lights the burners. A flame sensor proves flame. Also: heat exchanger, pressure switch, condensate drain, P-trap, GFCI, outdoor disconnect, data plate, air handler, mini-split, heat pump, furnace, thermostat, error code, short cycling.';
const AUTO_GLOSSARY_BODY = 'Auto body: bumper cover, fender, quarter panel, hood, rocker. R&I means remove and install. R&R means remove and replace. A blend paints into the next panel so the color matches. OEM is the original part. Aftermarket is a non-original part. ADAS calibration is the camera and radar aim after a repair. Also: clear coat, paint transfer, panel gap, VIN on the door jamb, dent, crease, scrape.';

export const GLOSSARY_TEXT = [GLOSSARY_HEADER, HVAC_GLOSSARY_BRANDS, HVAC_GLOSSARY_PARTS, AUTO_GLOSSARY_BODY].join(' ');

/** Short hint for the speech transcriber. Kept compact so the session shape stays compatible. */
export const TRANSCRIPTION_PROMPT = TRADE_KEYTERMS.join(', ');

export const PLUMBING_TERMS = ['shutoff', 'supply line', 'drain', 'P-trap', 'fixture', 'faucet', 'water heater', 'leak'];
export const ROOFING_TERMS = ['shingle', 'flashing', 'underlayment', 'drip edge', 'ridge', 'soffit', 'stain'];
export const ELECTRICAL_TERMS = ['outlet', 'switch', 'breaker', 'GFCI', 'junction', 'panel door'];
export const APPLIANCE_TERMS = ['model sticker', 'error code', 'gasket', 'drain pump', 'washer', 'dryer', 'refrigerator', 'dishwasher'];

/** Glossary lines for one live session. Other trades' terms are omitted so the call cannot drift. */
export function glossaryFor(mode: Mode): string {
  if (mode === 'hvac') return [GLOSSARY_HEADER, HVAC_GLOSSARY_BRANDS, HVAC_GLOSSARY_PARTS].join(' ');
  if (mode === 'auto-body') return [GLOSSARY_HEADER, AUTO_GLOSSARY_BODY].join(' ');
  if (mode === 'plumbing') return 'Plumbing words: shutoff, supply line, drain, trap, fixture, leak. Do not invent a model number.';
  if (mode === 'roofing') return 'Roofing words: shingle, flashing, underlayment, drip edge, stain. Do not invent a measurement. The caller stays on the ground.';
  if (mode === 'electrical') return 'Electrical words: outlet, switch, breaker, GFCI. The panel stays closed. Do not invent a wire size.';
  if (mode === 'fence') return 'Fence words: wood privacy, vinyl, chain link, aluminum, split rail, composite, walk gate, double drive, linear feet. Do not invent a measurement.';
  return 'Appliance words: model sticker, error code, gasket, drain pump. Do not invent a model number.';
}

/**
 * Short hint for the speech transcriber. A long comma-separated vocabulary list
 * gets echoed into the transcript ("R&I, R&R, blend, OEM, ADAS..."), so each
 * trade gets one sentence with a few real words instead of the whole dictionary.
 */
export function transcriptionPromptFor(mode: Mode): string {
  if (mode === 'hvac') return 'HVAC service call. Words you may hear: TXV, capacitor, furnace, thermostat.';
  if (mode === 'auto-body') return 'Auto body estimate. Words you may hear: bumper cover, fender, hood, VIN.';
  if (mode === 'plumbing') return 'Plumbing call. Words you may hear: shutoff, supply line, drain, leak.';
  if (mode === 'roofing') return 'Roofing call. Words you may hear: shingle, flashing, stain.';
  if (mode === 'electrical') return 'Electrical call. Words you may hear: outlet, switch, breaker, GFCI.';
  if (mode === 'fence') return 'Fence call. Words you may hear: privacy, vinyl, chain link, gate, linear feet.';
  return 'Appliance call. Words you may hear: model sticker, error code, gasket.';
}
