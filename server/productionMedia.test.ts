import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { stripPromptLeak } from '../shared/promptLeak';
import { buildLocalBrief } from '../shared/triage';
import { createHash } from 'node:crypto';
import { chaptersFor, parseByteRange, signMediaToken } from './estimateMedia';
import { issueOwnerToken } from './dashboardAuth';
import { issueFormToken } from './formToken';
import { resetRateLimits } from './limit';
import { setOverviewFetcher } from './overview';

const ORIGIN = 'https://noblezu-landing.onrender.com';

const LEAK = 'Hood has a dent and it has been like this for over a month. What do you, what should I show you first. Bumper, fender, quarter panel, hood, rocker panel, R&I, R&R, blend, OEM, aftermarket, ADAS, calibration, clear coat, paint transfer, panel gap, VIN, door jamb, dent, crease, scrape';

function jpeg(n: number): string {
  return `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9, n, n]).toString('base64')}`;
}

test('whisper vocabulary dumps are stripped before keyword matching', () => {
  const cleaned = stripPromptLeak(LEAK);
  assert.match(cleaned, /Hood has a dent/i);
  assert.match(cleaned, /over a month/i);
  assert.doesNotMatch(cleaned, /ADAS|aftermarket|R&R|quarter panel/i);
  const brief = buildLocalBrief({
    mode: 'auto-body',
    customerName: 'Dabo',
    transcript: [{ role: 'user', text: LEAK, at: 1 }],
    snapshotLabels: ['Customer photo', 'Customer photo', 'Customer photo'],
  });
  assert.equal(brief.fields.affectedPanels, 'Hood');
  assert.doesNotMatch(brief.headline, /Windshield|Quarter panel/);
  assert.doesNotMatch(brief.summary, /Customer photo/);
  assert.match(brief.summary, /Wide vehicle angle/);
  assert.deepEqual(chaptersFor(45).map((chapter) => chapter.timestampSec), [0, 12, 28, 41]);
  assert.deepEqual(parseByteRange('bytes=100-199', 4096), { start: 100, end: 199 });
  assert.equal(parseByteRange('bytes=5000-5001', 4096), 'invalid');
});

test('video and photos upload fast, stream with range requests, and stay owner-signed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-media-'));
  const file = path.join(dir, 'estimates.json');
  const media = path.join(dir, 'media');
  const previous = {
    estimates: process.env.DASHBOARD_ESTIMATES_PATH,
    media: process.env.MEDIA_DIR,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    base: process.env.PUBLIC_BASE_URL,
    key: process.env.OPENAI_API_KEY,
  };
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.MEDIA_DIR = media;
  process.env.DASHBOARD_AUTH_SECRET = 'test-media-secret';
  const mediaEmail = ['media', 'example.test'].join('@');
  process.env.JAYVER_LOGIN_EMAIL = mediaEmail;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update('media-password').digest('hex');
  process.env.LEAD_OWNER_MAP = JSON.stringify({ [ORIGIN]: 'jayver' });
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.OPENAI_API_KEY;
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  const ownerToken = issueOwnerToken('jayver', mediaEmail);
  async function call(url: string, init?: RequestInit & { origin?: string }) {
    let body = init?.body;
    const origin = init?.origin ?? ORIGIN;
    if (typeof body === 'string' && (init?.method || 'GET') === 'POST' && url.includes('/api/dashboard/estimates')) {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (!parsed.formToken) parsed.formToken = issueFormToken(origin, Date.now() - 4_000);
      body = JSON.stringify(parsed);
    }
    const response = await fetch(url, {
      ...init,
      body,
      headers: {
        ...(body && typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        Origin: origin,
        Authorization: `Bearer ${ownerToken}`,
        ...(init?.headers || {}),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      accept: response.headers.get('accept-ranges'),
      range: response.headers.get('content-range'),
      length: response.headers.get('content-length'),
      type: response.headers.get('content-type'),
      bodyText: text,
      body: text && (response.headers.get('content-type') || '').includes('json') ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  let hold = true;
  const aiOverview = {
    headline: 'Front hood dent on 2004 BMW 330Ci',
    problemSummary: 'Customer reports a dent on the front hood of a 2004 BMW 330Ci. Photos are saved for the estimator.',
    affectedAreas: ['Front hood'],
    keyFindings: ['Dent reported on the front hood.'],
    recommendedAction: 'Review the hood photos and send an initial estimate.',
    vehicleOrEquipment: '2004 BMW 330Ci',
    transcriptSummary: 'The customer focused on the front hood.',
  };
  const aiResponse = () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(aiOverview) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  setOverviewFetcher(async () => {
    const started = Date.now();
    while (hold && Date.now() - started < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return aiResponse();
  });

  try {
    const video = Buffer.alloc(4096, 7);
    const created = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      body: JSON.stringify({
        trade: 'HVAC',
        customerName: 'Dabo',
        equipment: '2004 BMW 330Ci',
        transcript: `Homeowner: ${LEAK}`,
        issueTitle: 'Quarter panel, Windshield, Bumper, Hood, Fender, Rocker, Door',
        issueSummary: 'Quarter panel, Windshield, Bumper, Hood, Fender, Rocker, Door · Paint transfer, Clear coat, Dent, Crease — Dabo reported the vocabulary list. Saved frames: Customer photo, Customer photo, Customer photo.',
        photos: [
          { label: 'Customer photo', dataUrl: jpeg(1), timestampSec: 5 },
          { label: 'Customer photo', dataUrl: jpeg(2), timestampSec: 9 },
          { label: 'Customer photo', dataUrl: jpeg(3), timestampSec: 14 },
        ],
        recordingConsent: true,
        videoBase64: video.toString('base64'),
        videoMimeType: 'video/webm',
        videoDurationSec: 45,
        hasAudio: true,
      }),
    });
    assert.equal(created.status, 201);
    const estimate = created.body.estimate as {
      id: string;
      issue: string;
      summary: string;
      issueSummary: string;
      videoUrl: string;
      videoMimeType: string;
      videoDurationSec: number;
      hasAudio: boolean;
      photos: { id: string; url: string; label: string; timestampSec: number }[];
      overview: { headline: string; problemSummary: string; affectedAreas: string[]; source: string };
      media: { videoUrl: string; photos: { label: string }[]; chapters: { label: string; timestampSec: number }[]; hasAudio: boolean };
    };
    assert.equal(estimate.issue, estimate.overview.problemSummary);
    assert.equal(estimate.summary, estimate.overview.problemSummary);
    assert.equal(estimate.issueSummary, estimate.overview.problemSummary);
    assert.match(estimate.summary, /hood/i);
    assert.match(estimate.summary, /330Ci|BMW/);
    assert.doesNotMatch(estimate.summary, /Customer photo|Saved frames|ADAS|Windshield/i);
    assert.ok(estimate.overview.affectedAreas.some((area) => /hood/i.test(area)));
    assert.equal(estimate.overview.affectedAreas.some((area) => /windshield/i.test(area)), false);
    assert.equal(estimate.overview.source, 'deterministic');
    assert.equal(estimate.videoMimeType, 'video/webm');
    assert.equal(estimate.videoDurationSec, 45);
    assert.equal(estimate.hasAudio, true);
    assert.match(estimate.videoUrl, new RegExp(`^http://127\\.0\\.0\\.1:${port}/api/dashboard/media/${estimate.id}/video\\?t=`));
    assert.equal(estimate.media.videoUrl, estimate.videoUrl);
    assert.deepEqual(estimate.media.chapters.map((chapter) => chapter.timestampSec), [0, 12, 28, 41]);
    assert.deepEqual(estimate.photos.map((photo) => photo.label), ['Furnace / unit overview', 'Model / serial sticker', 'Close-up of the issue']);
    assert.equal(estimate.photos.every((photo) => photo.url.startsWith(`http://127.0.0.1:${port}/api/dashboard/media/`)), true);
    assert.equal(estimate.media.hasAudio, true);

    const videoResponse = await fetch(estimate.videoUrl, { headers: { Range: 'bytes=100-199', Origin: ORIGIN } });
    assert.equal(videoResponse.status, 206);
    assert.equal(videoResponse.headers.get('accept-ranges'), 'bytes');
    assert.equal(videoResponse.headers.get('content-range'), 'bytes 100-199/4096');
    assert.equal(videoResponse.headers.get('access-control-allow-origin'), ORIGIN);
    const partial = Buffer.from(await videoResponse.arrayBuffer());
    assert.equal(partial.length, 100);
    assert.equal(partial[0], 7);

    const full = await fetch(estimate.videoUrl);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal((await full.arrayBuffer()).byteLength, 4096);

    const photo = await fetch(estimate.photos[0].url, { headers: { Origin: ORIGIN } });
    assert.equal(photo.status, 200);
    assert.match(photo.headers.get('content-type') || '', /jpeg/);
    assert.equal(photo.headers.get('access-control-allow-origin'), ORIGIN);

    const missing = await fetch(`${base}/api/dashboard/media/${estimate.id}/video`, { headers: { Origin: ORIGIN } });
    assert.equal(missing.status, 401);
    const foreign = signMediaToken(estimate.id, 'johnpaul');
    const rejected = await fetch(`${base}/api/dashboard/media/${estimate.id}/video?t=${encodeURIComponent(foreign)}`, { headers: { Origin: ORIGIN } });
    assert.equal(rejected.status, 403);
    const otherId = signMediaToken('est_other', 'demo');
    const mismatched = await fetch(`${base}/api/dashboard/media/${estimate.id}/video?t=${encodeURIComponent(otherId)}`);
    assert.equal(mismatched.status, 401);

    const listed = await call(`${base}/api/dashboard/estimates`, { origin: ORIGIN });
    const rows = listed.body.estimates as { id: string; videoUrl: string }[];
    assert.equal(rows[0]?.id, estimate.id);
    assert.match(rows[0]?.videoUrl || '', /\/video\?t=/);

    process.env.OPENAI_API_KEY = 'sk-test-overview';
    const started = Date.now();
    const fast = await call(`${base}/api/dashboard/estimates?syncAnalysis=false`, {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'fast-brief-1',
        trade: 'HVAC',
        customerName: 'Dabo',
        equipment: '2004 BMW 330Ci',
        transcript: 'Homeowner: The hood has a dent.',
        issueSummary: 'Saved frames: Customer photo, Customer photo.',
      }),
    });
    assert.equal(fast.status, 201);
    assert.ok(Date.now() - started < 1500);
    const fastEstimate = fast.body.estimate as { summary: string; overview: { source: string } };
    assert.equal(fastEstimate.overview.source, 'deterministic');
    assert.doesNotMatch(fastEstimate.summary, /Customer photo/);
    hold = false;
    await new Promise((resolve) => setTimeout(resolve, 80));
    const after = await call(`${base}/api/dashboard/estimates`);
    const updated = (after.body.estimates as { overview?: { source?: string; headline?: string } }[]).find((row) => row.overview?.source === 'openai');
    assert.equal(updated?.overview?.headline, 'Front hood dent on 2004 BMW 330Ci');

    const synced = await call(`${base}/api/dashboard/estimates?syncAnalysis=true`, {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'sync-brief-1',
        trade: 'HVAC',
        customerName: 'Dana',
        equipment: 'Carrier furnace',
        transcript: 'Homeowner: The furnace will not heat.',
      }),
    });
    assert.equal(synced.status, 201);
    const syncedEstimate = synced.body.estimate as { overview: { source: string; problemSummary: string }; summary: string };
    assert.equal(syncedEstimate.overview.source, 'openai');
    assert.equal(syncedEstimate.summary, syncedEstimate.overview.problemSummary);
    assert.doesNotMatch(syncedEstimate.summary, /Customer photo|Saved frames/);
  } finally {
    setOverviewFetcher(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    dash.resetDashboardEstimates();
    if (previous.estimates) process.env.DASHBOARD_ESTIMATES_PATH = previous.estimates;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    if (previous.media) process.env.MEDIA_DIR = previous.media;
    else delete process.env.MEDIA_DIR;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    if (previous.base) process.env.PUBLIC_BASE_URL = previous.base;
    else delete process.env.PUBLIC_BASE_URL;
    if (previous.key) process.env.OPENAI_API_KEY = previous.key;
    else delete process.env.OPENAI_API_KEY;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
