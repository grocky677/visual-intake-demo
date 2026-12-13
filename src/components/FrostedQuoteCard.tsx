import { formatRange, formatUsd } from '../../shared/pricing';

export type QuoteCardLine = {
  id: string;
  label: string;
  lowCents: number;
  highCents: number;
  note?: string;
};

function lineAmount(line: QuoteCardLine): string {
  if (line.id === 'minimum') return 'Minimum floor';
  if (line.highCents <= 0 && line.lowCents > 0) return `${formatUsd(line.lowCents)} on the low end`;
  if (line.highCents < line.lowCents) return `${formatUsd(line.lowCents)} low end · ${formatUsd(line.highCents)} high end`;
  return formatRange(line.lowCents, line.highCents);
}

/** Frosted range card. The numbers come from the trade price book. */
export function FrostedQuoteCard({
  title,
  lines,
  lowCents,
  highCents,
  note,
}: {
  title: string;
  lines: QuoteCardLine[];
  lowCents: number;
  highCents: number;
  note: string;
}) {
  return (
    <aside className="quote-card" data-testid="quote-card">
      <p className="kicker">Estimate range</p>
      <h2 className="serif">{title}</h2>
      <p className="quote-range" data-testid="quote-total">{formatRange(lowCents, highCents)}</p>
      <ul className="quote-lines">
        {lines.map((line) => (
          <li key={line.id} data-testid="quote-line">
            <span>{line.label}</span>
            <strong>{lineAmount(line)}</strong>
          </li>
        ))}
      </ul>
      <p className="fine">{note}</p>
    </aside>
  );
}
