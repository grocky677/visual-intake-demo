import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { CallPage } from './pages/CallPage';

/** One trade, at every path. There is no switcher and no other-trade route. */
export function TradeApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="*" element={<CallPage />} />
      </Routes>
    </BrowserRouter>
  );
}
