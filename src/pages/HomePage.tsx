import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getConfig } from '../api';
import { Shell } from '../components/Shell';
import { DEFAULT_BUSINESS_NAME } from '../../shared/clean';
import { MODE_LIST, MODES } from '../../shared/modes';
import { lockedBusinessName, TRADE_SITE_SLUG } from '../tradeSite';

export function HomePage() {
  const lockedName = lockedBusinessName();
  const [businessName, setBusinessName] = useState(lockedName || DEFAULT_BUSINESS_NAME);
  const modes = TRADE_SITE_SLUG ? MODE_LIST.filter((mode) => mode.id === TRADE_SITE_SLUG) : MODE_LIST;

  useEffect(() => {
    document.title = 'Visual Intake';
    if (lockedName) return;
    void getConfig()
      .then((config) => setBusinessName(config.businessName))
      .catch(() => undefined);
  }, [lockedName]);

  return (
    <Shell action={<Link to="/dashboard">Owner desk</Link>}>
      <main className="page">
        <section className="hero">
          <p className="kicker">Live AI visual intake</p>
          <h1 className="serif">See the job <em>before the truck rolls.</em></h1>
          <p className="business-line serif" data-testid="business-name">{businessName}</p>
          <p className="lede">
            Customers open a FaceTime-style camera call in the phone browser. No app to install.
            Dispatch gets a visual job brief — urgency, what was seen, and the frames — before anyone is sent.
          </p>
        </section>
        <div className="mode-grid">
          {modes.map((mode) => (
            <article key={mode.id} className="mode-card">
              <h2 className="serif" data-testid={`trade-card-${mode.id}`}>{mode.label}</h2>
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
          Customers fill a short form, then a live AI voice walks them through the camera call and writes the brief.{' '}
          {TRADE_SITE_SLUG ? MODES[TRADE_SITE_SLUG].safety : 'HVAC calls are visual dispatch and triage — never a binding price, and never a DIY electrical, refrigerant, or gas repair.'}
        </p>
      </main>
    </Shell>
  );
}
