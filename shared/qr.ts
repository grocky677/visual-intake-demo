/**
 * Byte-mode QR (ECC level M) for short URLs. Versions 2–6.
 * Enough for /b/:slug links. Finder patterns, timing, format bits, and Reed-Solomon
 * follow the QR spec so a phone camera can open the page.
 */

const ECC_BLOCKS: Record<number, { data: number; ecc: number; blocks: number }> = {
  2: { data: 16, ecc: 10, blocks: 1 },
  3: { data: 26, ecc: 16, blocks: 1 },
  4: { data: 18, ecc: 18, blocks: 2 },
  5: { data: 24, ecc: 22, blocks: 2 },
  6: { data: 16, ecc: 26, blocks: 4 },
};

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function mul(a: number, b: number): number {
  if (!a || !b) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rs(data: Uint8Array, eccLen: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < eccLen; i += 1) {
    const next = new Uint8Array(gen.length + 1);
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= mul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const out = new Uint8Array(data.length + eccLen);
  out.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const factor = out[i];
    if (!factor) continue;
    for (let j = 0; j < gen.length; j += 1) out[i + j] ^= mul(gen[j], factor);
  }
  return out.slice(data.length);
}

function pickVersion(len: number): number {
  for (const version of [2, 3, 4, 5, 6]) {
    const spec = ECC_BLOCKS[version];
    const capacity = spec.data * spec.blocks;
    if (len + 3 <= capacity) return version;
  }
  return 6;
}

function pushBits(bits: number[], value: number, length: number): void {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function dataCodewords(text: string, version: number): Uint8Array {
  const spec = ECC_BLOCKS[version];
  const capacity = spec.data * spec.blocks;
  const bytes = Array.from(Buffer.from(text)).slice(0, capacity - 3);
  const bits: number[] = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, 8);
  for (const byte of bytes) pushBits(bits, byte, 8);
  const maxBits = capacity * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(bits, 0, terminator);
  while (bits.length % 8) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let b = 0; b < 8; b += 1) value = (value << 1) | bits[i + b];
    words.push(value);
  }
  const pads = [0xec, 0x11];
  let pad = 0;
  while (words.length < capacity) {
    words.push(pads[pad % 2]);
    pad += 1;
  }
  const out: number[] = [];
  const blocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < spec.blocks; i += 1) {
    blocks.push(words.slice(offset, offset + spec.data));
    offset += spec.data;
  }
  const eccs = blocks.map((block) => Array.from(rs(Uint8Array.from(block), spec.ecc)));
  const maxData = spec.data;
  for (let i = 0; i < maxData; i += 1) for (const block of blocks) if (block[i] != null) out.push(block[i]);
  for (let i = 0; i < spec.ecc; i += 1) for (const block of eccs) out.push(block[i]);
  return Uint8Array.from(out);
}

function sizeOf(version: number): number {
  return 17 + 4 * version;
}

function reserved(version: number): boolean[][] {
  const n = sizeOf(version);
  const grid = Array.from({ length: n }, () => Array(n).fill(false));
  const mark = (r: number, c: number) => {
    if (r >= 0 && c >= 0 && r < n && c < n) grid[r][c] = true;
  };
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r += 1) for (let c = -1; c <= 7; c += 1) mark(r0 + r, c0 + c);
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  for (let i = 0; i < n; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  if (version >= 2) {
    const centers = version === 2 ? [6, 18] : version === 3 ? [6, 22] : version === 4 ? [6, 26] : version === 5 ? [6, 30] : [6, 34];
    for (const r of centers) {
      for (const c of centers) {
        if ((r < 9 && c < 9) || (r < 9 && c > n - 10) || (c < 9 && r > n - 10)) continue;
        for (let dr = -2; dr <= 2; dr += 1) for (let dc = -2; dc <= 2; dc += 1) mark(r + dr, c + dc);
      }
    }
  }
  for (let i = 0; i < 9; i += 1) {
    mark(8, i);
    mark(i, 8);
  }
  for (let i = 0; i < 8; i += 1) {
    mark(8, n - 1 - i);
    mark(n - 1 - i, 8);
  }
  mark(n - 8, 8);
  return grid;
}

function paintFinder(mod: (number | null)[][], r0: number, c0: number): void {
  for (let r = 0; r < 7; r += 1) {
    for (let c = 0; c < 7; c += 1) {
      const edge = r === 0 || c === 0 || r === 6 || c === 6;
      const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      mod[r0 + r][c0 + c] = edge || core ? 1 : 0;
    }
  }
}

function paintAlignment(mod: (number | null)[][], r0: number, c0: number): void {
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -2; c <= 2; c += 1) {
      const edge = Math.abs(r) === 2 || Math.abs(c) === 2;
      mod[r0 + r][c0 + c] = edge || (r === 0 && c === 0) ? 1 : 0;
    }
  }
}

const FORMAT_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function buildMatrix(text: string): { n: number; dark: boolean[][] } {
  const version = pickVersion(Buffer.byteLength(text));
  const n = sizeOf(version);
  const taken = reserved(version);
  const mod: (number | null)[][] = Array.from({ length: n }, () => Array(n).fill(null));
  paintFinder(mod, 0, 0);
  paintFinder(mod, 0, n - 7);
  paintFinder(mod, n - 7, 0);
  for (let i = 0; i < n; i += 1) {
    if (mod[6][i] == null) mod[6][i] = i % 2 === 0 ? 1 : 0;
    if (mod[i][6] == null) mod[i][6] = i % 2 === 0 ? 1 : 0;
  }
  const centers = version === 2 ? [18] : version === 3 ? [22] : version === 4 ? [26] : version === 5 ? [30] : [34];
  const all = [6, ...centers];
  for (const r of all) {
    for (const c of all) {
      if ((r < 9 && c < 9) || (r < 9 && c > n - 10) || (c < 9 && r > n - 10)) continue;
      paintAlignment(mod, r, c);
    }
  }
  mod[n - 8][8] = 1;
  const words = dataCodewords(text.slice(0, 90), version);
  const bits: number[] = [];
  for (const word of words) pushBits(bits, word, 8);
  let bit = 0;
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < n; i += 1) {
      const row = upward ? n - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (taken[row][c] || mod[row][c] != null) continue;
        mod[row][c] = bit < bits.length ? bits[bit] : 0;
        bit += 1;
      }
    }
    upward = !upward;
  }
  const format = FORMAT_M[0];
  const placeFormat = (row: number, col: number, index: number) => {
    mod[row][col] = (format >>> index) & 1;
  };
  for (let i = 0; i < 6; i += 1) placeFormat(8, i, i);
  placeFormat(8, 7, 6);
  placeFormat(8, 8, 7);
  placeFormat(7, 8, 8);
  for (let i = 9; i < 15; i += 1) placeFormat(14 - i, 8, i);
  for (let i = 0; i < 8; i += 1) placeFormat(n - 1 - i, 8, i);
  for (let i = 8; i < 15; i += 1) placeFormat(8, n - 15 + i, i);
  const dark = mod.map((row) => row.map((cell) => cell === 1));
  return { n, dark };
}

export function qrSvg(text: string): string {
  const { n, dark } = buildMatrix(text);
  const scale = 4;
  const quiet = 4;
  const dim = (n + quiet * 2) * scale;
  const rects: string[] = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (!dark[r][c]) continue;
      rects.push(`<rect x="${(c + quiet) * scale}" y="${(r + quiet) * scale}" width="${scale}" height="${scale}"/>`);
    }
  }
  const safe = text.replace(/[<&>]/g, '');
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges" role="img"><title>${safe}</title><rect width="100%" height="100%" fill="#fff"/>${rects.join('')}</svg>`;
}
