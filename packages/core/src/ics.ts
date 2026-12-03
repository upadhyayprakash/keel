// ADR 0006: reminders leave Keel as a calendar file (RFC 5545). Keel sends nothing itself.

export interface CalendarEvent {
  /** Stable, so importing the file again updates the same event. */
  uid: string;
  start: string;
  minutes: number;
  summary: string;
  description?: string;
  url?: string;
  /** Minutes before the start. */
  alerts: number[];
  updatedAt: string;
  cancelled?: boolean;
}

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const escape = (text: string) => text.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\;');

/** Lines longer than 75 bytes continue on the next line after a space, never splitting a character. */
function fold(line: string): string {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > 74) {
      out.push(current);
      current = ' ';
      size = 1;
    }
    current += ch;
    size += bytes;
  }
  out.push(current);
  return out.join('\r\n');
}

export function calendar(events: CalendarEvent[], now: string): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Keel//People//EN', 'CALSCALE:GREGORIAN'];
  for (const e of events) {
    const end = new Date(new Date(e.start).getTime() + e.minutes * 60_000).toISOString();
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${stamp(now)}`,
      `SEQUENCE:${Math.floor(new Date(e.updatedAt).getTime() / 1000) % 2_000_000_000}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(end)}`,
      `SUMMARY:${escape(e.summary)}`,
      ...(e.description ? [`DESCRIPTION:${escape(e.description)}`] : []),
      ...(e.url ? [`URL:${e.url.replace(/[\r\n]/g, '')}`] : []),
      `STATUS:${e.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    );
    if (!e.cancelled) {
      for (const before of e.alerts) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escape(e.summary)}`, `TRIGGER:-PT${before}M`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
