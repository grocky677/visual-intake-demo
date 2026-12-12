export type FrameHint = 'ok' | 'dark' | 'blur' | 'glare';

export type FrameScore = {
  hint: FrameHint;
  mean: number;
  variance: number;
  glareRatio: number;
  sharpness: number;
};

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Scores a raw RGBA buffer. Dark, glare, and blur use simple luminance stats so the phone can coach without a model. */
export function assessFrame(pixels: ArrayLike<number>, width: number, height: number): FrameScore {
  const count = Math.max(1, Math.floor(pixels.length / 4));
  const cols = Math.max(1, width);
  const rows = Math.max(1, height);
  let sum = 0;
  let glare = 0;
  const luma: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    const y = luminance(pixels[o] ?? 0, pixels[o + 1] ?? 0, pixels[o + 2] ?? 0);
    luma.push(y);
    sum += y;
    if (y >= 235) glare += 1;
  }
  const mean = sum / count;
  let varSum = 0;
  for (const y of luma) {
    const d = y - mean;
    varSum += d * d;
  }
  const variance = varSum / count;
  let edge = 0;
  let edgeN = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 1; x < cols; x += 1) {
      const i = y * cols + x;
      if (i < luma.length) {
        edge += Math.abs((luma[i] ?? 0) - (luma[i - 1] ?? 0));
        edgeN += 1;
      }
    }
  }
  const sharpness = edgeN ? edge / edgeN : 0;
  const glareRatio = glare / count;
  let hint: FrameHint = 'ok';
  if (mean < 42) hint = 'dark';
  else if (glareRatio > 0.12 && mean > 170) hint = 'glare';
  else if (variance < 80 && sharpness < 4) hint = 'blur';
  return { hint, mean, variance, glareRatio, sharpness };
}

export function frameCoach(hint: FrameHint): string {
  if (hint === 'dark') return 'Too dark. Turn on the flashlight or face a lamp, then hold still and tap Photo.';
  if (hint === 'blur') return 'That frame looks blurry. Brace the phone, hold still, and tap Photo again.';
  if (hint === 'glare') return 'Glare is washing out the label. Tilt the phone so the light is not bouncing straight back.';
  return '';
}
