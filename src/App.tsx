import { DemoApp } from './DemoApp';
import { TradeApp } from './TradeApp';

const TRADE_SITE =
  import.meta.env.VITE_TRADE_SLUG === 'hvac' ||
  import.meta.env.VITE_TRADE_SLUG === 'plumbing' ||
  import.meta.env.VITE_TRADE_SLUG === 'roofing' ||
  import.meta.env.VITE_TRADE_SLUG === 'electrical' ||
  import.meta.env.VITE_TRADE_SLUG === 'appliance-repair' ||
  import.meta.env.VITE_TRADE_SLUG === 'auto-body' ||
  import.meta.env.VITE_TRADE_SLUG === 'fence';

export function App() {
  if (TRADE_SITE) return <TradeApp />;
  return <DemoApp />;
}
