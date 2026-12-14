import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { applyPublicCors } from './cors';
import { isProduction } from './production';

export type StoredFrame = {
  id: string;
  label: string;
  timestampSec: number;
};

function mediaTtlMs(): number {
  const raw = Number(process.env.MEDIA_URL_TTL_MIN || 60);
  const minutes = Number.isFinite(raw) && raw > 0 ? raw : 60;
  return minutes * 60 * 1000;
}

const TOKEN_BUCKET_MS = 60 * 60 * 1000;
const MAX_TOKEN_LIFE_MS = 2 * 60 * 60 * 1000;

export function mediaRoot(): string {
  const configured = process.env.MEDIA_DIR?.trim();
  return configured || '/tmp/jet-media';
}

export function safeEstimateId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '');
  return clean.slice(0, 80);
}

export function estimateDir(estimateId: string): string {
  return path.join(mediaRoot(), safeEstimateId(estimateId));
}

export function mediaSigningSecret(): string {
  const secret = (process.env.DASHBOARD_AUTH_SECRET || process.env.SESSION_SECRET || '').trim();
  if (secret) return secret;
  if (isProduction()) return '';
  return 'dev-media-signing-key';
}

function signPayload(payload: string): string {
  return createHmac('sha256', mediaSigningSecret()).update(payload).digest('base64url');
}

export function signMediaToken(estimateId: string, ownerId: string, now = Date.now()): string {
  if (!mediaSigningSecret()) return '';
  // Round expiry up to the next UTC day so every dashboard refresh signs the same URL.
  // A changing ?t= made the <video> reload and jump back to 0:00 mid-playback.
  const exp = Math.ceil((now + mediaTtlMs()) / TOKEN_BUCKET_MS) * TOKEN_BUCKET_MS;
  const payload = `${estimateId}|${ownerId}|${exp}`;
  const body = Buffer.from(payload).toString('base64url');
  return `${body}.${signPayload(payload)}`;
}

export function readMediaToken(token: string, now = Date.now()): { estimateId: string; ownerId: string; exp: number } | null {
  if (!mediaSigningSecret() || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;
  let payload = '';
  try {
    payload = Buffer.from(body, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expected = signPayload(payload);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  const [estimateId, ownerId, expRaw] = payload.split('|');
  const exp = Number(expRaw);
  if (!estimateId || !ownerId || !Number.isFinite(exp) || exp <= now) return null;
  if (exp - now > MAX_TOKEN_LIFE_MS) return null;
  return { estimateId, ownerId, exp };
}

export function verifyMediaToken(token: string, estimateId: string, ownerId: string, now = Date.now()): boolean {
  const parsed = readMediaToken(token, now);
  return Boolean(parsed && parsed.estimateId === estimateId && parsed.ownerId === ownerId);
}

export function videoExtension(mime: string): string {
  if (/mp4/i.test(mime)) return 'mp4';
  if (/quicktime|\bmov\b/i.test(mime)) return 'mov';
  return 'webm';
}

/** Prefer the bytes that were uploaded over a mismatched Content-Type. */
export function describeVideo(mime: string, bytes?: Buffer): { ext: string; mime: string } {
  if (bytes && bytes.length >= 12) {
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return { ext: 'webm', mime: 'video/webm' };
    }
    if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = bytes.subarray(8, 12).toString('ascii');
      if (brand.startsWith('qt')) return { ext: 'mov', mime: 'video/quicktime' };
      return { ext: 'mp4', mime: 'video/mp4' };
    }
  }
  const ext = videoExtension(mime);
  if (ext === 'mp4') return { ext, mime: 'video/mp4' };
  if (ext === 'mov') return { ext, mime: 'video/quicktime' };
  return { ext: 'webm', mime: 'video/webm' };
}

export function writeVideoFile(estimateId: string, bytes: Buffer, mime: string): { ext: string; mime: string } {
  const dir = estimateDir(estimateId);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('video.')) fs.rmSync(path.join(dir, name));
  }
  const described = describeVideo(mime, bytes);
  fs.writeFileSync(path.join(dir, `video.${described.ext}`), bytes);
  return described;
}

export function deleteEstimateMedia(estimateId: string): void {
  fs.rmSync(estimateDir(estimateId), { recursive: true, force: true });
}

export function videoMetaForFile(file: string, fallbackMime: string): { mime: string; filename: string } {
  const buf = Buffer.alloc(16);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  const described = describeVideo(fallbackMime, buf);
  return { mime: described.mime, filename: `walkthrough.${described.ext}` };
}

export function writeFrameFiles(estimateId: string, frames: { label: string; bytes: Buffer; timestampSec: number }[]): StoredFrame[] {
  const dir = estimateDir(estimateId);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (/^frame-\d+\.jpg$/i.test(name)) fs.rmSync(path.join(dir, name));
  }
  return frames.slice(0, 12).map((frame, index) => {
    const id = `frame-${index}`;
    fs.writeFileSync(path.join(dir, `${id}.jpg`), frame.bytes);
    return { id, label: frame.label.slice(0, 80), timestampSec: Math.max(0, Math.round(frame.timestampSec)) };
  });
}

export function videoFile(estimateId: string, ext: string): string | null {
  const safeExt = videoExtension(ext === 'mp4' ? 'video/mp4' : ext === 'mov' ? 'video/quicktime' : 'video/webm');
  const file = path.join(estimateDir(estimateId), `video.${ext === 'mp4' || ext === 'mov' || ext === 'webm' ? ext : safeExt}`);
  if (!file.startsWith(estimateDir(estimateId))) return null;
  return fs.existsSync(file) ? file : null;
}

export function frameFile(estimateId: string, frameId: string): string | null {
  if (!/^frame-\d+$/.test(frameId)) return null;
  const file = path.join(estimateDir(estimateId), `${frameId}.jpg`);
  return fs.existsSync(file) ? file : null;
}

export function chaptersFor(durationSec: number): { label: string; timestampSec: number }[] {
  const duration = Math.max(0, Math.round(durationSec));
  if (duration <= 0) {
    return [
      { label: 'Arrival', timestampSec: 0 },
      { label: 'Equipment', timestampSec: 0 },
      { label: 'Issue', timestampSec: 0 },
      { label: 'Safety', timestampSec: 0 },
    ];
  }
  return [
    { label: 'Arrival', timestampSec: 0 },
    { label: 'Equipment', timestampSec: Math.round(duration * 0.27) },
    { label: 'Issue', timestampSec: Math.round(duration * 0.62) },
    { label: 'Safety', timestampSec: Math.min(duration, Math.round(duration * 0.91)) },
  ];
}

export function parseByteRange(header: string, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return 'invalid';
  const startRaw = match[1] ?? '';
  const endRaw = match[2] ?? '';
  if (!startRaw && !endRaw) return 'invalid';
  if (!startRaw) {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    const length = Math.min(size, Math.floor(suffix));
    return { start: size - length, end: size - 1 };
  }
  const start = Number(startRaw);
  const end = endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return 'invalid';
  if (start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

export function publicBaseFor(req: Request): string {
  const fromEnv = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  const forwarded = (req.get('x-forwarded-proto') || '').split(',')[0]?.trim();
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0]?.trim();
  if (host) {
    const proto = forwarded || req.protocol || 'https';
    return `${proto}://${host}`;
  }
  return 'https://visual-intake-demo.onrender.com';
}

export function sendVideo(req: Request, res: Response, file: string, mime: string, filename = 'walkthrough.webm'): void {
  applyPublicCors(req, res);
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '') || 'walkthrough.webm';
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime || 'video/webm');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, Content-Length, Content-Type, Content-Disposition');
  const size = fs.statSync(file).size;
  const method = req.method.toUpperCase();
  const rangeHeader = req.get('range');
  if (!rangeHeader) {
    res.setHeader('Content-Length', String(size));
    if (method === 'HEAD') {
      res.status(200).end();
      return;
    }
    fs.createReadStream(file).pipe(res);
    return;
  }
  const range = parseByteRange(rangeHeader, size);
  if (!range || range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${size}`);
    res.status(416).end();
    return;
  }
  const length = range.end - range.start + 1;
  res.status(206);
  res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  res.setHeader('Content-Length', String(length));
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(file, { start: range.start, end: range.end }).pipe(res);
}

export function sendFrame(req: Request, res: Response, file: string): void {
  applyPublicCors(req, res);
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type');
  if (req.method.toUpperCase() === 'HEAD') {
    res.setHeader('Content-Length', String(fs.statSync(file).size));
    res.status(200).end();
    return;
  }
  fs.createReadStream(file).pipe(res);
}

export function decodeDataUrl(value: unknown, kind: 'image' | 'video', maxChars: number): Buffer | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const pattern = kind === 'image'
    ? /^data:image\/jpeg(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i
    : /^data:video\/[a-z0-9.+-]+(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i;
  const match = pattern.exec(trimmed) || (/^[A-Za-z0-9+/=\s]+$/.test(trimmed) ? ['', trimmed] as const : null);
  if (!match) return null;
  const base64 = match[1].replace(/\s/g, '');
  if (base64.length < 8 || base64.length > maxChars) return null;
  const bytes = Buffer.from(base64, 'base64');
  return bytes.length ? bytes : null;
}

export function parseMultipart(body: Buffer, contentType: string): { fields: Record<string, string>; files: { name: string; mime: string; data: Buffer }[] } {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] || match?.[2] || '').trim();
  const fields: Record<string, string> = {};
  const files: { name: string; mime: string; data: Buffer }[] = [];
  if (!boundary) return { fields, files };
  const delimiter = Buffer.from(`--${boundary}`);
  let cursor = body.indexOf(delimiter);
  while (cursor >= 0) {
    const start = cursor + delimiter.length;
    if (body.subarray(start, start + 2).toString() === '--') break;
    const headerFrom = body[start] === 0x0d ? start + 2 : start;
    const next = body.indexOf(delimiter, headerFrom);
    const part = body.subarray(headerFrom, next === -1 ? body.length : next);
    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd < 0) break;
    const headers = part.subarray(0, headerEnd).toString('utf8');
    let data = part.subarray(headerEnd + 4);
    if (data.length >= 2 && data[data.length - 2] === 0x0d && data[data.length - 1] === 0x0a) data = data.subarray(0, -2);
    const name = /name="([^"]+)"/i.exec(headers)?.[1] || '';
    const mime = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() || 'application/octet-stream';
    if (/filename="/i.test(headers)) files.push({ name, mime, data: Buffer.from(data) });
    else if (name) fields[name] = data.toString('utf8');
    if (next < 0) break;
    cursor = next;
  }
  return { fields, files };
}

export function looksLikeJpeg(bytes: Buffer): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
}
