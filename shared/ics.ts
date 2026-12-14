/** iCalendar invites for confirmed, moved, and cancelled visits. */

export type InviteMethod = 'REQUEST' | 'CANCEL';

export type CalendarInvite = {
  uid: string;
  sequence: number;
  method: InviteMethod;
  start: number;
  end: number;
  summary: string;
  description: string;
  organizerEmail: string;
  organizerName: string;
  attendeeEmail: string;
  attendeeName: string;
};

function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\n|\r/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + (start === 0 ? 75 : 74));
    while (end > start && (bytes[end - 1] & 0xc0) === 0x80) end -= 1;
    if (end === start) end = Math.min(bytes.length, start + 1);
    const chunk = bytes.subarray(start, end).toString('utf8');
    parts.push(start === 0 ? chunk : ` ${chunk}`);
    start = end;
  }
  return parts.join('\r\n');
}

export function googleCalendarUrl(input: { title: string; start: number; end: number; details: string }): string {
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: input.title,
    dates: `${stamp(input.start)}/${stamp(input.end)}`,
    details: input.details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function buildInvite(input: CalendarInvite, now = Date.now()): string {
  const method = input.method === 'CANCEL' ? 'CANCEL' : 'REQUEST';
  const status = method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Jet//Booking//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${icsText(input.uid)}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(input.start)}`,
    `DTEND:${utcStamp(input.end)}`,
    `SEQUENCE:${Math.max(0, Math.floor(input.sequence))}`,
    `STATUS:${status}`,
    `SUMMARY:${icsText(input.summary)}`,
    `DESCRIPTION:${icsText(input.description)}`,
    `ORGANIZER;CN=${icsText(input.organizerName)}:mailto:${input.organizerEmail}`,
    `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=${icsText(input.attendeeName || 'Customer')}:mailto:${input.attendeeEmail}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

export type IcsIssue = string;

/** Structural checks for a single-event invite. Does not claim full RFC coverage. */
export function validateInvite(ics: string): IcsIssue[] {
  const issues: IcsIssue[] = [];
  if (!ics.endsWith('\r\n')) issues.push('missing CRLF ending');
  if (ics.includes('\n') && ics.split('\n').some((line) => !line.endsWith('\r') && line !== '')) issues.push('bare LF');
  const text = ics.replace(/\r\n[ \t]/g, '');
  const need = [
    'BEGIN:VCALENDAR',
    'END:VCALENDAR',
    'VERSION:2.0',
    'PRODID:',
    'BEGIN:VEVENT',
    'END:VEVENT',
    'UID:',
    'DTSTAMP:',
    'DTSTART:',
    'DTEND:',
    'SUMMARY:',
    'ORGANIZER',
    'ATTENDEE',
    'SEQUENCE:',
  ];
  for (const token of need) {
    if (!text.includes(token)) issues.push(`missing ${token}`);
  }
  const method = /METHOD:(REQUEST|CANCEL)/.exec(text);
  if (!method) issues.push('missing METHOD');
  if (method?.[1] === 'CANCEL' && !text.includes('STATUS:CANCELLED')) issues.push('cancel missing STATUS');
  if (method?.[1] === 'REQUEST' && !text.includes('STATUS:CONFIRMED')) issues.push('request missing STATUS');
  if (/METHOD:(REQUEST|CANCEL)/.test(text) && !/DTSTART:\d{8}T\d{6}Z/.test(text)) issues.push('DTSTART is not UTC');
  if (!/ORGANIZER[^:\r\n]*:mailto:\S+@\S+/.test(text)) issues.push('ORGANIZER mailto');
  return issues;
}
