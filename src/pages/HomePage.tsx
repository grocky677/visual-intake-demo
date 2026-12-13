import { useEffect } from 'react';
import { Shell } from '../components/Shell';

/** The combined six-trade picker is retired. Direct visits to `/` are answered with HTTP 410 by the server. */
export function HomePage() {
  useEffect(() => {
    document.title = 'Archived';
  }, []);

  return (
    <Shell>
      <main className="page">
        <section className="hero">
          <h1 className="serif">Archived</h1>
          <p className="lede">This page has been archived.</p>
        </section>
      </main>
    </Shell>
  );
}
