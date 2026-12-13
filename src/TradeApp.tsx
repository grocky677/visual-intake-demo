import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { BookPage } from './pages/BookPage';
import { CallPage } from './pages/CallPage';

/** One trade, at every path. The booking page never starts the camera call. */
export function TradeApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/book/:token" element={<BookPage />} />
        <Route path="*" element={<CallPage />} />
      </Routes>
    </BrowserRouter>
  );
}
