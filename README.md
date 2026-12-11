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

Open `/` to pick a mode, or go straight to a customer link. **Practice** is the default when no Gemini key is configured. It speaks a guided script (or shows the captions if the phone is muted), captures real camera frames, and writes a real brief. The owner desk is at `/dashboard`.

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

`/dashboard` lists briefs with mode, urgency, and status filters. Status moves through New, Reviewed, Quoted, and Booked. Open a ticket for the summary, structured fields, non-binding prep notes, frames, and transcript.

The share card edits the business name and copies the HVAC and auto body links.

Briefs and JPEGs live in SQLite plus files under `DATA_DIR` (default `./data`).

## Deploy on Render

`render.yaml` defines a Node web service on the starter plan with a 1 GB disk mounted at `/var/data`. Disks are single-instance and replace zero-downtime deploys with a short swap. Only files under that mount survive a restart, so `DATA_DIR` is set to `/var/data`.

Add `GEMINI_API_KEY` in the Dashboard (the blueprint leaves it unset). Render terminates TLS, so an iPhone can open the `onrender.com` URL directly.

```bash
npm ci --include=dev && npm run build
npm start
```

Health check: `GET /api/health`.

## Safety

HVAC system instructions and the practice script tell the caller this is not a price quote, and they refuse electrical, refrigerant, and gas-line repair advice. A reported gas smell, smoke, or sparking surfaces a leave-the-area banner. Urgency is scored from the caller's words, not from the assistant's own safety examples. Generated summaries and prep notes drop dollar amounts and DIY repair sentences before they are saved.
