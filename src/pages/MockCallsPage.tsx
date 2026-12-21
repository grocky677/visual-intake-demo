import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Shell } from '../components/Shell';
import { apiUrl } from '../lib/endpoint';

type Estimate = {
  id: string;
  trade: string;
  customerName: string;
  issueTitle: string;
  issueSummary: string;
  equipment: string;
  transcript: string;
  ownerNote: string;
  scopeOfWork: string[];
};

type Profile = { email: string; platformOwner?: boolean; trade?: string | null; csrfToken?: string };

export function MockCallsPage() {
  const [email, setEmail] = useState('zutais03@gmail.com');
  const [password, setPassword] = useState('');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [rows, setRows] = useState<Estimate[]>([]);
  const [selected, setSelected] = useState<Estimate | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadBoard() {
    const me = await fetch(apiUrl('/api/dashboard/auth/me'), { credentials: 'include' });
    if (!me.ok) {
      setProfile(null);
      setRows([]);
      return;
    }
    const body = (await me.json()) as Profile;
    setProfile(body);
    const list = await fetch(apiUrl('/api/dashboard/estimates'), { credentials: 'include' });
    if (!list.ok) {
      setError('Could not load calls.');
      return;
    }
    const data = (await list.json()) as { estimates?: Estimate[] };
    setRows(data.estimates || []);
    setError('');
  }

  useEffect(() => {
    document.title = 'Owner mock calls · Jet';
    void loadBoard().catch(() => undefined);
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const response = await fetch(apiUrl('/api/dashboard/auth/login'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Jet-Session': 'cookie' },
      body: JSON.stringify({ email, password }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(body.error || 'Could not sign in.');
      return;
    }
    setPassword('');
    await loadBoard();
  }

  return (
    <Shell action={<Link to="/dashboard">Owner desk</Link>}>
      <main className="page desk">
        <header className="desk-head">
          <div>
            <p className="kicker">Owner dashboard</p>
            <h1 className="serif">Trade mock calls</h1>
          </div>
          <p className="fine">{profile ? `${rows.length} in this view` : 'Sign in to inspect calls'}</p>
        </header>
        {!profile && (
          <section className="entry-card">
            <form data-testid="dashboard-login" onSubmit={(event) => void onSubmit(event)}>
              <label className="field">
                <span>Email</span>
                <input data-testid="dashboard-email" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <label className="field">
                <span>Password</span>
                <input data-testid="dashboard-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
              </label>
              {error && <p className="error-banner">{error}</p>}
              <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            </form>
          </section>
        )}
        {profile && (
          <>
            <p className="fine" data-testid="dashboard-scope">
              {profile.platformOwner
                ? 'Platform owner view: every trade niche is visible here.'
                : `This account stays on its assigned trade${profile.trade ? ` (${profile.trade})` : ''}.`}
            </p>
            {error && <p className="error-banner">{error}</p>}
            <div className="table-wrap">
              <table className="jobs" data-testid="mock-call-table">
                <thead>
                  <tr>
                    <th>Trade</th>
                    <th>Call</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td data-testid={`trade-${row.id}`}>{row.trade}</td>
                      <td>
                        <button type="button" className="linkish" data-testid="mock-call-card" onClick={() => setSelected(row)}>
                          <strong>{row.issueTitle || row.customerName}</strong>
                        </button>
                      </td>
                      <td>{row.issueSummary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selected && (
              <section className="share" data-testid="mock-call-detail">
                <p className="kicker">{selected.trade}</p>
                <h2 className="serif">{selected.issueTitle}</h2>
                <p>{selected.issueSummary}</p>
                <p className="fine">Extracted job info: {selected.equipment}</p>
                {selected.scopeOfWork?.length ? (
                  <ul>
                    {selected.scopeOfWork.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                ) : null}
                <pre className="transcript" data-testid="mock-call-transcript">{selected.transcript}</pre>
                {selected.ownerNote && <p className="note">{selected.ownerNote}</p>}
              </section>
            )}
          </>
        )}
      </main>
    </Shell>
  );
}
