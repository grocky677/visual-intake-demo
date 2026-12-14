# Owner dashboard API

The calljetai.com owner dashboard calls these routes on the Jet API. Every path below is under `/api/dashboard`. The same handlers also exist under `/api/settings` for the same-origin desk; the landing site should use `/api/dashboard`.

The browser origin must be one of the existing exact allowlist entries. `https://calljetai.com` and `https://www.calljetai.com` are on that list. There is no wildcard origin. A preflight from any other host does not receive `Access-Control-Allow-Origin`.

## CORS

Preflight (`OPTIONS`) and the real response both send:

| Header | Value |
| --- | --- |
| `Access-Control-Allow-Origin` | The request `Origin`, only when it is on the allowlist |
| `Access-Control-Allow-Credentials` | `true` for those dashboard origins |
| `Access-Control-Allow-Methods` | `GET, POST, PUT, PATCH, DELETE, OPTIONS` |
| `Access-Control-Allow-Headers` | `Content-Type, Authorization, X-Intake-Token, X-Jet-Session, X-Jet-CSRF` |

Send `credentials: 'include'` (or the equivalent) on every call. Do not send `Access-Control-Allow-Origin: *`.

## Auth and CSRF

Sign in with the existing owner login. Cookie sessions are what the dashboard uses.

`POST /api/dashboard/auth/login`

Headers: `Content-Type: application/json`, `Origin: https://calljetai.com`, `X-Jet-Session: cookie`

Body: `{ "email": "owner@example.com", "password": "..." }`

`200`: `{ "ok": true, "ownerId": "testco", "ownerName": "Test Plumbing Co", "email": "owner@example.com", "csrfToken": "<token>" }`

The response sets the `jet_owner_session` cookie (`HttpOnly`, `SameSite=None`, `Secure` in production). Keep `csrfToken`. It is not the app password.

`GET /api/dashboard/auth/me` with the cookie and `Origin` returns the same profile, including `csrfToken`.

`POST /api/dashboard/auth/logout` with the cookie, `Origin`, and `X-Jet-CSRF` ends the session.

State-changing calls (`POST`, `PUT`, `PATCH`, `DELETE`) that send the session cookie must also send:

- `Origin: https://calljetai.com` (or `https://www.calljetai.com`)
- `X-Jet-CSRF: <csrfToken from login>`
- `Content-Type: application/json` when there is a body

Missing or wrong CSRF, or an origin that is not a dashboard origin, returns `403` `{ "error": "Request blocked." }`. No cookie and no bearer token returns `401` `{ "error": "Sign in required." }`.

A legacy `Authorization: Bearer <token>` still skips CSRF. New dashboard code should use the cookie and `X-Jet-CSRF`.

## Gmail

The app password is checked with a test message to that same address. It is stored only when Gmail accepts it. Responses never include the password.

### Read status

`GET /api/dashboard/office`

`200`:

```json
{
  "gmail": { "status": "not_connected", "address": "", "attention": "" },
  "schedule": { }
}
```

`gmail.status` is `not_connected`, `connected`, or `needs_attention`. When connected, `address` is the Gmail address. `attention` is a short sentence when Gmail must be reconnected.

### Connect and send the test email

`POST /api/dashboard/gmail`

Body: `{ "gmail": "owner@gmail.com", "appPassword": "abcd efgh ijkl mnop" }`

Spaces in the app password are removed. What remains must be 16 letters or digits.

`200`: the same object as `GET /api/dashboard/office`, with `gmail.status` of `connected`.

`400`: `{ "error": "..." }` when the address or password is invalid, Gmail refuses it, or `DATA_ENCRYPTION_KEY` is not set on the server. Nothing is saved.

`429`: `{ "error": "Too many Gmail attempts. Try again shortly." }` plus `Retry-After`. The limit is 5 attempts per owner per 15 minutes.

### Disconnect

`POST /api/dashboard/gmail/disconnect`

No body. `200` is the office object with `gmail.status` of `not_connected`.

## Hours, slot length, and follow-ups

`GET /api/dashboard/office` returns `schedule`. `PUT /api/dashboard/office` saves it. Omitted fields keep their current values.

`schedule`:

| Field | Meaning |
| --- | --- |
| `timezone` | IANA name. Default `America/New_York`. |
| `slotMinutes` | Integer 15–240. Default 60. |
| `bufferMinutes` | Integer 0–180. Gap after each visit. Default 0. |
| `horizonDays` | Integer 1–90. How far ahead a customer can book. Default 30. |
| `hours` | One key per day: `sun`, `mon`, `tue`, `wed`, `thu`, `fri`, `sat`. Each value is `null` (closed) or `{ "open": "08:00", "close": "17:00" }`. `open` must be earlier than `close`. |
| `blackouts` | Array of `YYYY-MM-DD` dates, shop-local. |
| `quoteFollowups` | `true` sends a reminder 24 hours after a quote email and again at 72 hours, then stops. Default `true`. |
| `appointmentReminders` | `true` sends a reminder about 24 hours before a booked visit. Default `true`. |

Example body for `PUT /api/dashboard/office`:

```json
{
  "timezone": "America/New_York",
  "slotMinutes": 60,
  "bufferMinutes": 15,
  "horizonDays": 30,
  "hours": {
    "sun": null,
    "mon": { "open": "08:00", "close": "17:00" },
    "tue": { "open": "08:00", "close": "17:00" },
    "wed": { "open": "08:00", "close": "17:00" },
    "thu": { "open": "08:00", "close": "17:00" },
    "fri": { "open": "08:00", "close": "17:00" },
    "sat": null
  },
  "blackouts": ["2026-12-25"],
  "quoteFollowups": true,
  "appointmentReminders": false
}
```

`200` is the full office object. `400` is `{ "error": "..." }`.

## Appointments

### List

`GET /api/dashboard/calendar`

`200`:

```json
{
  "timezone": "America/New_York",
  "visits": [
    {
      "estimateId": "est_...",
      "customerName": "Ada Lovelace",
      "email": "ada@example.com",
      "status": "booked",
      "date": "2026-12-16",
      "window": "",
      "startAt": "2026-12-16T14:00:00.000Z",
      "endAt": "2026-12-16T15:00:00.000Z",
      "timeLabel": "Wed, Dec 16 · 9:00 AM–10:00 AM",
      "notes": ""
    }
  ]
}
```

`status` is `booked` or `cancelled`. Older visits may have `window` set to `morning`, `afternoon`, or `evening` and empty `startAt` / `endAt`.

### Open slots

`GET /api/dashboard/calendar/slots`

`200`: `{ "slots": [{ "start": 1768000000000, "end": 1768003600000, "label": "Wed, Dec 16 · 9:00 AM–10:00 AM", "day": "2026-12-16" }] }`

`start` and `end` are Unix milliseconds. Use `start` when rescheduling.

### Cancel

`POST /api/dashboard/calendar/:estimateId/cancel`

No body. Emails the customer a calendar cancellation when the visit was booked.

`200` is the calendar list object. `404` `{ "error": "Visit not found." }`. `409` `{ "error": "This visit is not booked." }`.

### Reschedule

`POST /api/dashboard/calendar/:estimateId/reschedule`

Body: `{ "start": 1768000000000 }`

`start` must be one of the open slot starts. Emails the customer an updated invite.

`200` is the calendar list object. `400` `{ "error": "That time is not open. Choose another." }`. `409` `{ "error": "That time was just taken. Pick another." }`.
