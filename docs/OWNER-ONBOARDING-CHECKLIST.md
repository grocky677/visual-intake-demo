# Onboarding a signed business

Use this after a shop has agreed to use Jet. The brand on the site and in email is Jet.

## What to collect

- Business name, as it should appear to customers
- Owner id: short lowercase slug, such as `testco` (letters, numbers, hyphens, up to 40 characters)
- Owner email and a password they will use to sign in
- Trade: HVAC, plumbing, roofing, appliance repair, auto body, or fence
- Phone number, if you want it on the desk
- Timezone, if it is not Eastern (`America/New_York`)
- The website where the quote button will live

Do not collect a normal Google password. The owner creates a Gmail app password themselves, in Settings, after the account exists.

## Create the account

On a machine that is not production (no `RENDER`, no production `DATABASE_URL`):

```bash
npm run owner:create -- --id testco --name "Test Plumbing Co" --email owner@example.com --trade plumbing
```

The command creates the business and the desk login in the local database, then prints the server settings that are still done by hand:

- Add the printed object to `OWNER_LOGINS`
- Add the printed origin to `LEAD_OWNER_MAP` so leads from that trade site land on this owner
- Set `BOOKING_BASE_URL_TESTCO` when the booking page should use a specific host
- Confirm `DATA_ENCRYPTION_KEY` is set. Gmail app passwords are encrypted with that key and are never shown again, logged, or included in exports

Restart the server after those values change. Do not run the command against production.

## Gmail app password (the owner does this)

1. Sign in at `/login` with the desk email and password.
2. Open Settings.
3. Turn on 2-Step Verification on the Google account if it is not already on.
4. Open [App passwords](https://myaccount.google.com/apppasswords) and create one for Jet.
5. Paste the Gmail address and the 16-character app password. Spaces do not matter.
6. Click **Send test email**. Jet sends a test to that same address and saves the connection only if Gmail accepts it.
7. The page should say **Connected as** that address. **Disconnect** removes it.

If Gmail later rejects the password, customer mail falls back to the Jet sender with Reply-To set to the owner, and Settings shows that Gmail needs attention.

## Hours

Still in Settings:

- Mark each weekday open or closed, with opening and closing times
- Slot length defaults to 60 minutes
- Buffer is the gap after each visit before the next slot
- Customers can book up to 30 days ahead unless you change it
- Timezone defaults to `America/New_York`
- Blackout dates are one `YYYY-MM-DD` per line
- Quote reminders (24 hours and 72 hours) and the visit reminder (about 24 hours before) are on until you uncheck them

Save hours.

## Website button

Paste the script the create command printed, on the shop site:

```html
<script src="https://YOUR-API-HOST/widget.js" data-business="testco" async></script>
```

`testco` is the slug from the command. The button opens that trade's Jet call. Leads are stored for the owner in `LEAD_OWNER_MAP`.

## How mail and booking behave

- Quote emails, booking confirmations, follow-ups, and new-lead alerts send from the owner's Gmail when it is connected: `Business name <their gmail>`
- If Gmail is not connected, or Google rejects the sign-in, Jet sends the message. Customer mail keeps Reply-To set to the owner. A new-lead alert keeps the current Jet sender
- A booked visit has an exact start and end. The customer gets an `.ics` invite and an Add to Google Calendar link. The owner gets the same invite
- Moving the visit sends an updated invite. Cancelling sends a cancellation
- Quote reminders stop once the customer books, or after the second reminder
- Every follow-up has an unsubscribe link. That stops later follow-ups for that customer. It does not cancel a visit they already booked

Text messages stay off until 10DLC is in place. Do not turn SMS on for this.

## Test before you hand it over

1. Sign in and confirm Settings shows **Not connected**, then connect Gmail and confirm the test message arrived.
2. Approve a test quote and confirm the customer email came from the owner's Gmail.
3. Open the booking link. Only open times inside the hours should appear. Past times, blackout dates, and times already booked should be missing.
4. Book a slot. The customer and the owner should both get a calendar invite that opens in Google, Outlook, or Apple Calendar.
5. From the Calendar tab, reschedule, then cancel. The customer should get both emails.
6. Disconnect Gmail and send another quote. It should still arrive, from Jet, with Reply-To set to the owner.
7. Click unsubscribe on a follow-up and confirm another reminder does not go out.

Delete the test lead when you are done.
