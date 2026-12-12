import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CallPage } from './pages/CallPage';
import { DashboardPage } from './pages/DashboardPage';
import { HomePage } from './pages/HomePage';
import { JoinPage } from './pages/JoinPage';
import { QuotePage } from './pages/QuotePage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/call/:mode" element={<CallPage />} />
        <Route path="/embed/:mode" element={<CallPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/quote/:token" element={<QuotePage />} />
        <Route path="/q/:token" element={<QuotePage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
