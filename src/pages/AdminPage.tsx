import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Shell } from '../components/Shell';
import { apiUrl } from '../lib/endpoint';
import { MODES } from '../../shared/modes';
import { isMode, type Mode } from '../../shared/types';

type TenantRow = { id: string; slug: string; name: string; status: string; tradeTemplate: string; phone: string };

export function AdminPage() {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugNote, setSlugNote] = useState('');
  const [trade, setTrade] = useState<Mode>('hvac');
  const [accent, setAccent] = useState('#c9ad72');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [dailyCap, setDailyCap] = useState('5.00');
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ page: string; script: string; qrSvg: string; ownerEmail: string } | null>(null);

  useEffect(() => {
    document.title = 'Super-admin · Visual Intake';
    void fetch(apiUrl('/api/auth/me')).then(async (response) => {
      if (!response.ok) {
        navigate('/login');
        return;
      }
      const body = (await response.json()) as { user?: { role?: string } };
      if (body.user?.role !== 'super_admin') navigate('/dashboard');
      else void load();
    });
  }, [navigate]);

  async function load() {
    const response = await fetch(apiUrl('/api/admin/tenants'));
    if (response.ok) setTenants((await response.json()) as TenantRow[]);
  }

  async function checkSlug(value: string) {
    setSlug(value.toLowerCase());
    if (value.trim().length < 3) {
      setSlugNote('');
      return;
    }
    const response = await fetch(apiUrl(`/api/admin/slugs/${encodeURIComponent(value.toLowerCase())}`));
    const body = (await response.json()) as { available?: boolean; error?: string };
    setSlugNote(body.available ? 'Available' : body.error || 'Not available');
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setError('');
    const response = await fetch(apiUrl('/api/admin/tenants'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        slug,
        trade,
        accentColor: accent,
        phone,
        email,
        ownerEmail,
        ownerPassword,
        dailyCapDollars: dailyCap,
      }),
    });
    const body = (await response.json()) as { error?: string; page?: string; script?: string; qrSvg?: string; ownerEmail?: string };
    if (!response.ok) {
      setError(body.error || 'Could not add the business.');
      return;
    }
    setCreated({ page: body.page || '', script: body.script || '', qrSvg: body.qrSvg || '', ownerEmail: body.ownerEmail || ownerEmail });
    setName('');
    setSlug('');
    void load();
  }

  async function viewAs(next: string) {
    await fetch(apiUrl('/api/admin/view-as'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: next }),
    });
    navigate('/dashboard');
  }

  return (
    <Shell action={<Link to="/dashboard">Owner desk</Link>}>
      <main className="page desk">
        <p className="kicker">Super-admin</p>
        <h1 className="serif">Businesses</h1>
        <section className="entry-card" data-testid="add-business">
          <h2 className="serif">Add new business</h2>
          <form onSubmit={(event) => void onCreate(event)}>
            <label className="field"><span>Business name</span><input data-testid="admin-name" value={name} onChange={(event) => setName(event.target.value)} required /></label>
            <label className="field">
              <span>Address slug</span>
              <input data-testid="admin-slug" value={slug} onChange={(event) => void checkSlug(event.target.value)} required />
              {slugNote && <em className="fine">{slugNote}</em>}
            </label>
            <label className="field">
              <span>Trade template</span>
              <select value={trade} onChange={(event) => isMode(event.target.value) && setTrade(event.target.value)}>
                {Object.values(MODES).map((mode) => (
                  <option key={mode.id} value={mode.id}>{mode.label}</option>
                ))}
              </select>
            </label>
            <label className="field"><span>Accent</span><input data-testid="admin-accent" value={accent} onChange={(event) => setAccent(event.target.value)} /></label>
            <label className="field"><span>Phone</span><input value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
            <label className="field"><span>Public email</span><input value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label className="field"><span>Daily AI cap (dollars)</span><input value={dailyCap} onChange={(event) => setDailyCap(event.target.value)} /></label>
            <label className="field"><span>Owner email</span><input data-testid="admin-owner-email" value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} required /></label>
            <label className="field"><span>Initial password</span><input data-testid="admin-owner-password" type="password" value={ownerPassword} onChange={(event) => setOwnerPassword(event.target.value)} required /></label>
            {error && <p className="error-banner">{error}</p>}
            <button className="btn btn-primary" type="submit">Create business</button>
          </form>
          {created && (
            <div data-testid="admin-created">
              <p><a href={created.page}>{created.page}</a></p>
              <p className="fine" data-testid="admin-script">{created.script}</p>
              <div className="qr-card" dangerouslySetInnerHTML={{ __html: created.qrSvg }} />
              <p className="fine">Owner login: {created.ownerEmail}</p>
            </div>
          )}
        </section>
        <section data-testid="tenant-list">
          <h2 className="serif">Tenants</h2>
          <ul className="shots">
            {tenants.map((tenant) => (
              <li key={tenant.id}>
                <strong>{tenant.name}</strong> · /b/{tenant.slug} · {tenant.status} · {tenant.tradeTemplate}
                <button type="button" className="btn btn-ghost" onClick={() => void viewAs(tenant.slug)}>View as</button>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </Shell>
  );
}
