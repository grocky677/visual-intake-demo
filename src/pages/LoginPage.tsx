import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Shell } from '../components/Shell';
import { apiUrl } from '../lib/endpoint';

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const magic = params.get('magic');
    const response = await fetch(apiUrl(magic ? '/api/auth/magic-redeem' : '/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(magic ? { token: magic } : { email, password }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string; user?: { role?: string } };
    setBusy(false);
    if (!response.ok) {
      setError(body.error || 'Could not sign in.');
      return;
    }
    navigate(body.user?.role === 'super_admin' ? '/admin' : '/dashboard');
  }

  return (
    <Shell>
      <main className="page">
        <section className="entry-card">
          <p className="kicker">Owner desk</p>
          <h1 className="serif">Sign in</h1>
          <p className="fine">Owners see only their business. A super-admin can open every desk.</p>
          <form data-testid="login-form" onSubmit={(event) => void onSubmit(event)}>
            {!params.get('magic') && (
              <>
                <label className="field">
                  <span>Email</span>
                  <input data-testid="login-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} />
                </label>
                <label className="field">
                  <span>Password</span>
                  <input data-testid="login-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
                </label>
              </>
            )}
            {error && <p className="error-banner">{error}</p>}
            <button className="btn btn-primary" type="submit" disabled={busy} data-testid="login-submit">
              {busy ? 'Signing in…' : params.get('magic') ? 'Open the desk' : 'Sign in'}
            </button>
          </form>
        </section>
      </main>
    </Shell>
  );
}
