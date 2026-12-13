import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { isSealed, openSealed, seal } from './crypto';

function recordingsDir(): string {
  const root = process.env.DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(root, 'recordings');
}

function safeId(id: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(id);
}

export function findRecording(id: string): { file: string; mime: string } | null {
  if (!safeId(id)) return null;
  const dir = recordingsDir();
  const mp4 = path.join(dir, `${id}.mp4`);
  const webm = path.join(dir, `${id}.webm`);
  if (fs.existsSync(mp4)) return { file: mp4, mime: 'video/mp4' };
  if (fs.existsSync(webm)) return { file: webm, mime: 'video/webm' };
  return null;
}

/** Detects the container from the bytes, since browsers sometimes send a blank or wrong type (iOS Safari). */
export function sniffContainer(body: Buffer, mime: string): 'mp4' | 'webm' {
  if (body.length >= 12 && body.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (body.length >= 4 && body.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return mime.includes('mp4') || mime.includes('quicktime') ? 'mp4' : 'webm';
}

export function saveRecording(id: string, body: Buffer, mime: string): { mime: string } | null {
  if (!safeId(id) || body.length < 32) return null;
  const ext = sniffContainer(body, mime);
  const dir = recordingsDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${id}.${ext}`);
  const other = path.join(dir, `${id}.${ext === 'mp4' ? 'webm' : 'mp4'}`);
  fs.writeFileSync(target, seal(body));
  if (fs.existsSync(other)) fs.rmSync(other);
  return { mime: ext === 'mp4' ? 'video/mp4' : 'video/webm' };
}

function safeUpload(uploadId: string): string {
  return /^[a-zA-Z0-9_-]{1,40}$/.test(uploadId) ? uploadId : 'default';
}

/**
 * Stores one slice of a chunked upload. Slices may arrive in any order and a retried slice overwrites
 * its own index. A separate upload id keeps a retry from mixing with an older attempt.
 * When every slice for that upload has arrived they are joined into the recording.
 */
export function saveRecordingPart(id: string, index: number, total: number, body: Buffer, mime: string, uploadId = ''): 'partial' | { mime: string } | null {
  if (!safeId(id) || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 400 || index < 0 || index >= total || body.length < 1) return null;
  if (uploadId && !/^[a-zA-Z0-9_-]{1,40}$/.test(uploadId)) return null;
  const dir = path.join(recordingsDir(), 'parts', id, safeUpload(uploadId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, String(index).padStart(4, '0') + '.part'), body);
  const have = fs.readdirSync(dir).filter((name) => name.endsWith('.part')).length;
  if (have < total) return 'partial';
  const parts: Buffer[] = [];
  for (let i = 0; i < total; i += 1) {
    const file = path.join(dir, String(i).padStart(4, '0') + '.part');
    if (!fs.existsSync(file)) return 'partial';
    parts.push(fs.readFileSync(file));
  }
  const saved = saveRecording(id, Buffer.concat(parts), mime);
  fs.rmSync(path.join(recordingsDir(), 'parts', id), { recursive: true, force: true });
  return saved;
}

export function readRecordingBytes(id: string): { mime: string; bytes: Buffer } | null {
  const found = findRecording(id);
  if (!found) return null;
  const raw = fs.readFileSync(found.file);
  try {
    return { mime: found.mime, bytes: isSealed(raw) ? openSealed(raw) : raw };
  } catch {
    return null;
  }
}

export function removeRecording(id: string): void {
  const found = findRecording(id);
  if (found) fs.rmSync(found.file, { force: true });
}

export type ByteRange = { start: number; end: number };

export function parseByteRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0) return 'unsatisfiable';
  const startRaw = match[1];
  const endRaw = match[2];
  if (!startRaw && !endRaw) return 'unsatisfiable';
  let start = startRaw ? Number(startRaw) : Math.max(0, size - Number(endRaw || 0));
  let end = endRaw && startRaw ? Number(endRaw) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
    return 'unsatisfiable';
  }
  end = Math.min(end, size - 1);
  return { start, end };
}

export function sendBytes(req: Request, res: Response, data: Buffer, mime: string): void {
  sendBuffer(req, res, data, mime);
}

function sendBuffer(req: Request, res: Response, data: Buffer, mime: string): void {
  const size = data.length;
  const range = parseByteRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, size);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (range === 'unsatisfiable') {
    res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  if (range) res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  res.setHeader('Content-Length', String(end - start + 1));
  res.end(data.subarray(start, end + 1));
}

export function sendRecording(req: Request, res: Response, file: string, mime: string): void {
  const raw = fs.readFileSync(file);
  if (isSealed(raw)) {
    let data: Buffer;
    try {
      data = openSealed(raw);
    } catch {
      res.status(500).json({ error: 'The recording could not be opened.' });
      return;
    }
    sendBuffer(req, res, data, mime);
    return;
  }
  const size = raw.length;
  const range = parseByteRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, size);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (range === 'unsatisfiable') {
    res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    return;
  }
  if (!range) {
    res.setHeader('Content-Length', String(size));
    fs.createReadStream(file).pipe(res);
    return;
  }
  res.status(206);
  res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  res.setHeader('Content-Length', String(range.end - range.start + 1));
  fs.createReadStream(file, { start: range.start, end: range.end }).pipe(res);
}
