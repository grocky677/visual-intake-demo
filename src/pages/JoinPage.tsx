import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { isPublicSiteMode } from '../../shared/site';
import { isMode } from '../../shared/types';

export function JoinPage() {
  const params = useParams();
  const token = params.token || '';
  const [mode, setMode] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    void fetch(`/api/join/${encodeURIComponent(token)}/redeem`, { method: 'POST' })
      .then(async (response) => {
        const body = (await response.json()) as { mode?: string; error?: string };
        if (!response.ok || !body.mode) throw new Error(body.error || 'This join link was already used or has expired.');
        setMode(body.mode);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'This join link is not valid.'));
  }, [token]);

  if (isMode(mode)) return <Navigate to={isPublicSiteMode(mode) ? `/call/${mode}` : '/'} replace />;
  return (
    <main className="page">
      <section className="done-card">
        <p className="kicker">Join link</p>
        <h1 className="serif">{error ? 'Link unavailable' : 'Opening the call…'}</h1>
        {error && <p>{error}</p>}
      </section>
    </main>
  );
}
