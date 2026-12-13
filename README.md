# Visual Intake

Live AI visual intake for local service businesses. A customer opens a FaceTime-style camera call in the phone browser — no app to install — and the shop gets a structured **visual job brief**.

Two modes:

- **Heating & Cooling** at `/call/hvac`. The call walks the thermostat and any error code, the indoor unit, the outdoor condenser, the model/serial plate, and visible water, ice, or damage. Urgency separates an emergency (gas smell, an active water leak, no heat or cooling in extreme weather) from urgent and standard work.
- **Auto Body & Detailing** at `/call/auto-body`. The call walks a lit vehicle, close-ups of dents or paint, and the VIN sticker on the driver door jamb.

Both modes are **visual dispatch and triage**. The assistant does not quote a binding price and does not give DIY electrical, refrigerant, or gas-line repair steps.

## Run it locally

Node.js 22.13 or newer.

```bash
npm install
npm test
npm run dev
```

The dev app is at `http://localhost:5173`. The API and the Gemini relay listen on port 3000. To run the production build on one port:

```bash
npm run build
npm start
```

The server binds `0.0.0.0` and uses `PORT` (default `3000`).

`GET /` on this service is archived (HTTP 410). Open a customer link such as `/call/hvac`, or deploy a one-trade static site with `npm run build:trade`. **Practice** is the default when no Gemini key is configured. It speaks a guided script (or shows the captions if the phone is muted), captures real camera frames, and writes a real brief. The owner desk is at `/dashboard`.

The first launch includes two sample briefs, marked Sample, so the desk is not empty. Their frames are illustrated stand-ins. A practice or live call stores frames from the phone camera. Delete the samples whenever you like.

## Live voice

The browser never receives a server key.

- `OPENAI_API_KEY` mints a short-lived Realtime token at `POST /api/realtime/session`. The phone then opens a WebRTC call (voice `cedar` by default, and the assistant greets first) with server VAD and instant barge-in. Camera frames go in about every two seconds, and the model can call `capture_clear_shot` when the view is clear.
- `GEMINI_API_KEY` uses the WebSocket relay at `/api/live` (voice Aoede). Playback stops the moment the caller speaks.
- If both keys are set, OpenAI is used. Settings can pin one provider or paste a key for that browser tab only. A key that starts with `sk-` is OpenAI. Anything else is Gemini. Pasted keys are not stored on the brief.
- With no key, Practice uses the best on-device voice it can find and shows a Demo voice pill. Captions stay off unless CC is tapped.

The walkthrough itself is recorded in the browser (MP4 on iOS Safari, WebM elsewhere, about 800 kbps) and uploaded to the brief. The owner desk album plays that video, with the stills underneath. Range requests are enabled so Safari can scrub.

Optional model overrides: `GEMINI_LIVE_MODEL` (default `gemini-4-live`) and `GEMINI_TEXT_MODEL` (default `gemini-2.5-flash`, used to structure a live brief). If the text model is unavailable, the brief is structured on the server from the transcript and frame labels.

On iPhone, tap **Start live visual call** and allow the camera and microphone. That tap also resumes Web Audio, which iOS requires before playback. Practice voice uses the speech synthesizer and follows the mute switch. Live Gemini audio plays through Web Audio.

If the live connection fails, the call can continue in Practice without dropping the camera. Ending the call still writes the brief.

## Owner desk

`/dashboard` is the service CRM. Every call lands as a job and moves through New Call, Estimating, Pending Boss Approval, Estimate Approved, Sent to Customer, Customer Accepted, Scheduled, and Completed, or Declined.

The desk has a pipeline board and a table, search, and filters for niche, stage, and urgency. Open a job for the activity timeline, call media, the technician scope of work, and the customer estimate.

A fresh database seeds three demo jobs so the boss-approval flow is visible after deploy: an HVAC no-heat / burnt fuse waiting on approval, an auto body bumper scrape already approved, and an HVAC capacitor the customer has accepted.

Ending a call writes the brief and then drafts the scope and estimate. The same draft can be generated again from the job. `gpt-4.1-mini` chooses the diagnosis and the line-item codes when `OPENAI_API_KEY` is set. A deterministic HVAC / auto-body analyzer does that job when the key is missing, the request fails, or the daily cap is spent. JavaScript prices every line, the diagnostic credit, tax, and both totals. The model never supplies a total.

Every new estimate stays in Pending Boss Approval until a lead tech approves it. Customers do not get a final estimate, the SMS, or Mark Sent until that approval is recorded with a name and time. Editing a line recalculates the totals and sends the estimate back through approval.

`DAILY_OPENAI_CAP_USD` defaults to `5.00`. The desk shows today’s spend against that cap and warns at 80%.

The share card edits the business name and copies the HVAC and auto body links.

## Businesses, pricebooks, and the website widget

Each shop is a tenant. `/`, `/call/hvac`, `/call/auto-body`, and `/embed/hvac` stay on the seeded active `noblezu-demo` business, which carries the HVAC and auto body starter pricebooks. `/b/noblezu-auto-demo` is the auto body starter. New shops are added at `/admin`.

Owners sign in at `/login` and see only their calls, pricebook, embed kit, and usage. The live voice stays `cedar`. The 74px white Photo button, the electrical safety banner, and the Yes/No recording question are not editable. Tenants can change the business name, logo, and one accent color. Prices are integer cents.

Outside production, when `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` are unset, the database bootstraps:

- super-admin `admin@noblezu.demo` / `DemoAdmin-noblezu-2026`
- demo owner `owner@noblezu.demo` / `DemoOwner-noblezu-2026`

Those passwords are not seeded when `NODE_ENV=production`. Set the env vars (or `SUPER_ADMIN_TOKEN`) before relying on the desk in production. The embed notes are in `docs/embed-matrix.md`.

To roll back: deploy the previous release. The migration only adds tables and nullable-default columns on the existing Postgres database, and it does not add a Render service. The previous release ignores the new tables. A local SQLite file under `DATA_DIR` can be deleted to start fresh.

Briefs, quotes, consent timestamps, daily spend, keyframe bytes, and the quote audit trail live in Postgres when `DATABASE_URL` is set. With no `DATABASE_URL`, the same schema is created in SQLite under `DATA_DIR` (default `./data`) so local development and tests do not need a database server. Photo files are also cached on disk. Set `DATA_ENCRYPTION_KEY` to seal snapshots and recordings at rest. Twilio, SMTP, S3 or Cloudflare R2, LiveKit, ServiceTitan, and ServiceM8 stay off until their environment variables are set.

## One-trade static sites

`npm run build:trade` reads `TRADE_SLUG` (`hvac`, `plumbing`, `roofing`, `fence`, `appliance-repair`, or `auto-body`), optional `OWNER_ID` (default `demo`), optional `BUSINESS_NAME`, and `API_BASE_URL` (default `https://visual-intake-demo.onrender.com`). `VITE_TRADE` is accepted as an alias for `TRADE_SLUG`. Electrical is not a build target. A fence build with no `BUSINESS_NAME` is branded Jet Fence & Gate, and a roofing build is branded Jet Roofing. It writes a static site to `dist-trade/`. On Render Static Sites, set `publishPath` to `dist-trade` and add a rewrite from `/*` to `/index.html`.

```bash
TRADE_SLUG=hvac API_BASE_URL=https://visual-intake-demo.onrender.com npm run build:trade
```

Each site is only that trade. FaceTime sessions, quotes, uploads, and `/api/dashboard/estimates` are sent to `API_BASE_URL`.

## Deploy on Render

`render.yaml` defines one Node web service on the starter plan and a Basic Postgres database. `DATABASE_URL` is wired from that database. The service binds `0.0.0.0` and uses `PORT`.

Add `GEMINI_API_KEY` in the Dashboard (the blueprint leaves it unset). Render terminates TLS, so an iPhone can open the `onrender.com` URL directly.

```bash
npm ci --include=dev && npm run build
npm start
```

Health check: `GET /healthz` (and `GET /api/health`). Both report the server and the database. `GET /api/probe` is the synthetic check.

## Safety

HVAC system instructions and the practice script tell the caller this is not a price quote, and they refuse electrical, refrigerant, and gas-line repair advice. A reported gas smell, smoke, or sparking surfaces a leave-the-area banner. Urgency is scored from the caller's words, not from the assistant's own safety examples. Generated summaries and prep notes drop dollar amounts and DIY repair sentences before they are saved.
