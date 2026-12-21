import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminPage } from './pages/AdminPage';
import { CallPage } from './pages/CallPage';
import { DashboardPage } from './pages/DashboardPage';
import { HomePage } from './pages/HomePage';
import { JoinPage } from './pages/JoinPage';
import { LoginPage } from './pages/LoginPage';
import { MockCallsPage } from './pages/MockCallsPage';
import { BookPage } from './pages/BookPage';
import { QuotePage } from './pages/QuotePage';

/** The API host's app. The combined trade picker is archived; individual call links still open. */
export function DemoApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/call/:mode" element={<CallPage />} />
        <Route path="/embed/:mode" element={<CallPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/b/:slug" element={<CallPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/dashboard/mock-calls" element={<MockCallsPage />} />
        <Route path="/quote/:token" element={<QuotePage />} />
        <Route path="/q/:token" element={<QuotePage />} />
        <Route path="/book/:token" element={<BookPage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
