import { MODES } from './modes';
import { isMode, type Mode } from './types';

export const TRADE_SLUGS = ['hvac', 'plumbing', 'roofing', 'electrical', 'appliance-repair', 'auto-body', 'fence'] as const;

export type TradeSlug = (typeof TRADE_SLUGS)[number];

export function isTradeSlug(value: string): value is TradeSlug {
  return (TRADE_SLUGS as readonly string[]).includes(value) && isMode(value);
}

/** Customer-facing name. Each one names only that trade. */
export function tradeHeadline(mode: Mode): string {
  if (mode === 'auto-body') return 'Auto Body & Detailing';
  if (mode === 'fence') return 'Jet Fence & Gate';
  return MODES[mode].label;
}

export function tradeDescription(mode: Mode): string {
  if (mode === 'hvac') return 'Live AI visual intake for heating and cooling. A phone-browser camera call that turns the system into a visual brief.';
  if (mode === 'plumbing') return 'Live AI visual intake for plumbing. A phone-browser camera call that turns the fixture and the leak into a visual brief.';
  if (mode === 'roofing') return 'Live AI visual intake for roofing. A phone-browser camera call from the ground that turns the roof into a visual brief.';
  if (mode === 'electrical') return 'Live AI visual intake for electrical work. A phone-browser camera call that turns the device into a visual brief. The panel stays closed.';
  if (mode === 'appliance-repair') return 'Live AI visual intake for appliance repair. A phone-browser camera call that turns the appliance into a visual brief.';
  if (mode === 'fence') return 'Live AI visual intake for Jet Fence & Gate. A phone-browser camera call that walks the fence line and turns it into a visual brief.';
  return 'Live AI visual intake for auto body and detailing. A phone-browser camera call that turns the damage into a visual brief.';
}

/** Other trades' customer-facing names, used to prove a built page does not mention them. */
export function otherTradeNames(mode: Mode): string[] {
  return TRADE_SLUGS.filter((slug) => slug !== mode).map((slug) => tradeHeadline(slug));
}
