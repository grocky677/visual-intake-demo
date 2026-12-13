import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="10" fill="currentColor" />
      <circle cx="16" cy="16" r="5.5" fill="#d4d4d0" />
      <path d="M16 6.5v3.2M16 22.3V25.5M6.5 16h3.2M22.3 16H25.5" stroke="#d4d4d0" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function Shell({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <Mark />
          <span>Heating & Cooling</span>
        </Link>
        <div className="topbar-action">{action}</div>
      </header>
      {children}
    </>
  );
}
