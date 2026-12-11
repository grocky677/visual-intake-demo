import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getConfig } from '../api';
import { Shell } from '../components/Shell';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { MODE_LIST } from '../../shared/modes';

export function HomePage() {
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);

  useEffect(() => {
    document.title = 'Visual Intake';
    void getConfig()
      .then((config) => setBusinessName(config.businessName))
      .catch(() => undefined);
  }, []);

  return (
    <Shell action={<Link to="/dashboard">Owner desk</Link>}>
      <main className="page">
        <section className="hero">
          <p className="kicker">Live AI visual intake</p>
          <h1 className="serif">See the job before the truck rolls.</h1>
          <p className="business-line serif" data-testid="business-name">{businessName}</p>
          <p className="lede">
            Customers open a FaceTime-style camera call in the phone browser. No app to install.
            Dispatch gets a visual job brief — urgency, what was seen, and the frames — before anyone is sent.
          </p>
        </section>
        <div className="mode-grid">
          {MODE_LIST.map((mode) => (
            <article key={mode.id} className="mode-card">
              <p className="kicker">{mode.label}</p>
              <h2 className="serif">{mode.id === 'hvac' ? 'Show the system.' : 'Walk the damage.'}</h2>
              <p>{mode.summary}</p>
              <ul className="shots">
                {mode.shots.map((shot) => (
                  <li key={shot}>{shot}</li>
                ))}
              </ul>
              <Link className="btn btn-primary" to={mode.path} data-testid={`mode-${mode.id}`}>
                Start {mode.short} call
              </Link>
            </article>
          ))}
        </div>
        <p className="fine">
          Practice mode runs with the phone camera and writes a real brief, even with no API key.
          Live Gemini voice is optional. HVAC calls are visual dispatch and triage — never a binding price, and never a DIY electrical, refrigerant, or gas repair.
        </p>
      </main>
    </Shell>
  );
}
