export type LineEvidence = {
  code: string;
  at: number;
  transcript: string;
  snapshotLabel: string;
};

export function groundLines(
  brief: {
    createdAt: number;
    transcript: { role: string; text: string; at: number }[];
    snapshots: { label: string }[];
  },
  codes: string[],
): LineEvidence[] {
  const spoken = brief.transcript.filter((line) => line.role === 'user' && line.text.trim());
  const quote = (spoken[spoken.length - 1]?.text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const at = spoken[spoken.length - 1]?.at || brief.createdAt;
  const snapshotLabel = brief.snapshots[0]?.label || '';
  const seen = new Set<string>();
  const links: LineEvidence[] = [];
  for (const code of codes) {
    const key = code.toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    links.push({ code: key, at, transcript: quote, snapshotLabel });
  }
  return links;
}
