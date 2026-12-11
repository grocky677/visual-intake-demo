import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CallPage } from './pages/CallPage';
import { DashboardPage } from './pages/DashboardPage';
import { HomePage } from './pages/HomePage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/call/:mode" element={<CallPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
