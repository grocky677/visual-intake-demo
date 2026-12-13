import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TradeApp } from './TradeApp';
import './styles.css';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <TradeApp />
  </StrictMode>,
);
