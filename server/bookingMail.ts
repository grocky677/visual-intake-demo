import { logError, logWarn } from './log';
import { bookingPageUrl, businessNameFor, customerFirstName } from './bookingLink';
import { emailFromName, formatDollars, ownerReplyAddress, sendTransportMail } from './quoteNotifications';
import { reserveOwnerSend } from './sendBudget';

export type BuiltNotice = { subject: string; text: string; html: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function oneLine(value: string, max: number): string {
  const clean = value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max).trim();
}

function greeting(name: string): string {
  const first = customerFirstName(name);
  return first ? `Hello ${first},` : 'Hello,';
}

function button(href: string, label: string): string {
  const safeHref = escapeHtml(href);
  return `<a href="${safeHref}" style="display:inline-block;background:#111110;color:#f4efe4;text-decoration:none;padding:14px 22px;border-radius:999px;font-weight:600;margin:0 8px 8px 0;">${escapeHtml(label)}</a>`;
}

function shell(body: string): string {
  return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f6f3ec;color:#1c1a16;font-family:Georgia,serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px 24px;">
    ${body}
    <p style="margin:28px 0 0;color:#6e675c;font-family:Arial,sans-serif;font-size:12px;">Sent with Jet</p>
  </div>
</body></html>`;
}

function kicker(): string {
  return `<p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>`;
}

/** Shop-local clock, for example "Thu Dec 17 3:00 PM". */
export function compactWhen(startMs: number, timeZone: string): string {
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(startMs));
  return formatted.replace(/,/g, '');
}

export function clockOnly(startMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(startMs));
}

export function buildRequestReceivedMail(input: {
  customerName: string;
  businessName: string;
  when: string;
  bookingUrl: string;
  reschedule?: boolean;
}): BuiltNotice {
  const hello = greeting(input.customerName);
  const subject = oneLine(
    input.reschedule
      ? `We received your reschedule request - ${input.businessName}`
      : `We received your visit request - ${input.businessName}`,
    180,
  );
  const lead = input.reschedule
    ? `We received your request to move your visit to ${input.when} with ${input.businessName}. It is not confirmed yet. ${input.businessName} will confirm shortly.`
    : `We received your request for ${input.when} with ${input.businessName}. It is not confirmed yet. ${input.businessName} will confirm shortly.`;
  const text = [hello, '', lead, '', 'View or change your request:', input.bookingUrl, '', 'Sent with Jet'].join('\n');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(hello)}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)}</p>
    <p style="margin:0 0 8px;font-size:22px;">${escapeHtml(input.when)}</p>
    <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#6e675c;">Held for you. Not confirmed yet.</p>
    <p style="margin:20px 0;">${button(input.bookingUrl, 'View or change')}</p>
    <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;word-break:break-all;"><a href="${escapeHtml(input.bookingUrl)}">${escapeHtml(input.bookingUrl)}</a></p>
  `);
  return { subject, text, html };
}

export function buildSuggestionMail(input: {
  customerName: string;
  businessName: string;
  when: string;
  acceptLabel: string;
  note: string;
  bookingUrl: string;
}): BuiltNotice {
  const hello = greeting(input.customerName);
  const subject = oneLine(`A new time for your visit - ${input.businessName}`, 180);
  const lead = `${input.businessName} suggested a different time: ${input.when}.`;
  const acceptUrl = `${input.bookingUrl}?accept=1`;
  const changeUrl = `${input.bookingUrl}?change=1`;
  const lines = [hello, '', lead];
  if (input.note) lines.push('', `Note: ${input.note}`);
  lines.push('', `${input.acceptLabel}:`, acceptUrl, '', 'Pick a different time:', changeUrl, '', 'Sent with Jet');
  const text = lines.join('\n');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(hello)}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)}</p>
    <p style="margin:0 0 8px;font-size:22px;">${escapeHtml(input.when)}</p>
    ${input.note ? `<p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;">Note: ${escapeHtml(input.note)}</p>` : ''}
    <p style="margin:20px 0;">${button(acceptUrl, input.acceptLabel)}${button(changeUrl, 'Pick a different time')}</p>
  `);
  return { subject, text, html: html };
}

export function buildUnavailableMail(input: {
  customerName: string;
  businessName: string;
  bookingUrl: string;
  cancelled: boolean;
}): BuiltNotice {
  const hello = greeting(input.customerName);
  const subject = oneLine(
    input.cancelled ? `Your visit request was cancelled - ${input.businessName}` : `That time is not available - ${input.businessName}`,
    180,
  );
  const lead = input.cancelled
    ? `Your visit request with ${input.businessName} was cancelled. The time is no longer held.`
    : `That time is not available with ${input.businessName}.`;
  const text = [hello, '', lead, '', 'Pick another time:', input.bookingUrl, '', 'Sent with Jet'].join('\n');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(hello)}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)} Pick another time when you are ready.</p>
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Pick another time')}</p>
    <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;word-break:break-all;"><a href="${escapeHtml(input.bookingUrl)}">${escapeHtml(input.bookingUrl)}</a></p>
  `);
  return { subject, text, html };
}

export function buildHoldReleasedMail(input: {
  customerName: string;
  businessName: string;
  bookingUrl: string;
}): BuiltNotice {
  const hello = greeting(input.customerName);
  const subject = oneLine(`That time is no longer held - ${input.businessName}`, 180);
  const lead = `That time is no longer held with ${input.businessName}. Pick another time and they will confirm it.`;
  const text = [hello, '', lead, '', input.bookingUrl, '', 'Sent with Jet'].join('\n');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(hello)}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)}</p>
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Pick another time')}</p>
  `);
  return { subject, text, html };
}

export function buildOwnerRequestAlert(input: {
  name: string;
  job: string;
  address: string;
  phone: string;
  when: string;
  quote: string;
  reviewUrl: string;
  reschedule?: boolean;
}): BuiltNotice {
  const who = oneLine(input.name, 120) || 'Customer';
  const when = oneLine(input.when, 80);
  const reschedule = input.reschedule === true;
  const heading = reschedule ? 'Reschedule request' : 'New booking request';
  const subject = oneLine(`${heading} - ${who}, ${when}`, 180);
  const move = reschedule ? `${who} wants to move their visit to ${when || 'a new time'}.` : '';
  const rows: { label: string; value: string }[] = [
    { label: 'Customer', value: who },
  ];
  if (input.job) rows.push({ label: 'Job', value: oneLine(input.job, 200) });
  if (input.address) rows.push({ label: 'Address', value: oneLine(input.address, 200) });
  if (input.phone) rows.push({ label: 'Phone', value: oneLine(input.phone, 40) });
  if (when) rows.push({ label: 'Time', value: when });
  if (input.quote) rows.push({ label: 'Quote', value: oneLine(input.quote, 40) });
  const text = [heading, ...(move ? ['', move] : []), '', ...rows.map((row) => `${row.label}: ${row.value}`), '', `Review and approve: ${input.reviewUrl}`, '', 'Sent with Jet'].join('\n');
  const htmlRows = rows.map((row) => `<p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:14px;"><strong>${escapeHtml(row.label)}:</strong> ${escapeHtml(row.value)}</p>`).join('');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:18px;">${escapeHtml(heading)}</p>
    ${move ? `<p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(move)}</p>` : ''}
    ${htmlRows}
    <p style="margin:20px 0 0;">${button(input.reviewUrl, 'Review and approve')}</p>
  `);
  return { subject, text, html };
}

export function buildOwnerHoldReminder(input: {
  name: string;
  when: string;
  reviewUrl: string;
}): BuiltNotice {
  const subject = oneLine(`Booking request still waiting - ${input.name || 'Customer'}, ${input.when}`, 180);
  const lead = `A booking request from ${input.name || 'a customer'} is still waiting${input.when ? ` for ${input.when}` : ''}. The hold ends 24 hours after they asked.`;
  const text = [lead, '', `Review and approve: ${input.reviewUrl}`, '', 'Sent with Jet'].join('\n');
  const html = shell(`
    ${kicker()}
    <p style="margin:0 0 12px;font-size:18px;">Booking request still waiting</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)}</p>
    <p style="margin:20px 0 0;">${button(input.reviewUrl, 'Review and approve')}</p>
  `);
  return { subject, text, html };
}

export async function sendCustomerBookingMail(input: {
  ownerId: string;
  to: string;
  businessName: string;
  notice: BuiltNotice;
}): Promise<'sent' | 'skipped' | 'failed'> {
  try {
    const to = input.to.trim().toLowerCase();
    if (!to) return 'skipped';
    if (input.ownerId) {
      const allowed = await reserveOwnerSend(input.ownerId);
      if (!allowed) {
        logWarn(`booking mail cap reached for ${input.ownerId}`);
        return 'skipped';
      }
    }
    const replyTo = ownerReplyAddress(input.ownerId);
    const channel = await sendTransportMail(to, {
      subject: input.notice.subject,
      text: input.notice.text,
      html: input.notice.html,
      fromName: emailFromName(input.businessName),
      businessName: input.businessName,
      ownerId: input.ownerId,
      ...(replyTo ? { replyTo } : {}),
    });
    if (channel.status === 'sent') return 'sent';
    if (channel.status === 'failed') {
      logError('booking mail failed');
      return 'failed';
    }
    return 'skipped';
  } catch (error) {
    logError(error instanceof Error ? 'booking mail failed' : 'booking mail failed');
    return 'failed';
  }
}

export function customerBookingUrl(ownerId: string, trade: string, token: string): string {
  return bookingPageUrl(ownerId, trade, token);
}

export function customerBusiness(ownerId: string, trade: string): string {
  return businessNameFor(ownerId, trade);
}

export function quoteLabel(amount: number): string {
  return amount > 0 ? formatDollars(amount) : '';
}
