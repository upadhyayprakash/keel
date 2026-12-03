import * as chrono from 'chrono-node';
import { formatDay, ymd } from './dates';
import { KeelError } from './errors';

// ADR 0006: meeting and reminder times. Stored as UTC instants; read and shown in a named zone.

const ALIASES: Record<string, string> = {
  utc: 'UTC',
  gmt: 'UTC',
  ist: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  et: 'America/New_York',
  est: 'America/New_York',
  edt: 'America/New_York',
  eastern: 'America/New_York',
  ct: 'America/Chicago',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  central: 'America/Chicago',
  mt: 'America/Denver',
  mst: 'America/Denver',
  mountain: 'America/Denver',
  pt: 'America/Los_Angeles',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  pacific: 'America/Los_Angeles',
  uk: 'Europe/London',
  bst: 'Europe/London',
  cet: 'Europe/Paris',
  sgt: 'Asia/Singapore',
};

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function parseZone(input: string): string {
  const text = input.trim();
  const alias = ALIASES[text.toLowerCase()];
  if (alias) return alias;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: text }).resolvedOptions().timeZone;
  } catch {
    throw new KeelError(`Unknown time zone "${input}".`, 'Use a name like America/Chicago or Asia/Kolkata, or ist, ct, et, pt, utc.');
  }
}

/** The wall clock in `zone` at an instant, as plain numbers. */
function wall(instant: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute') };
}

/** Minutes `zone` is ahead of UTC at that instant. */
function offsetMinutes(instant: Date, zone: string): number {
  const w = wall(instant, zone);
  return Math.round((Date.UTC(w.y, w.m - 1, w.d, w.h, w.min) - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/** The instant at which the wall clock in `zone` reads this. */
export function fromWall(y: number, m: number, d: number, h: number, min: number, zone: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const first = guess - offsetMinutes(new Date(guess), zone) * 60_000;
  // A second pass settles times next to a daylight saving change.
  return new Date(guess - offsetMinutes(new Date(first), zone) * 60_000);
}

export interface WhenOptions {
  zone?: string | null;
  /** True for plans (a bare weekday means the next one), false for history. */
  forward: boolean;
  /** Plans must name a time of day. History may not, and then means noon. */
  needTime: boolean;
}

/** "sat 9am", "2026-12-05 20:30" or "yesterday 9pm", read as a wall clock in `zone`. Returns a UTC ISO instant. */
export function parseWhen(input: string, now: Date, opts: WhenOptions): string {
  const zone = opts.zone || localZone();
  const bad = () => new KeelError(`Can't read the time "${input}".`, 'Examples: "sat 9am", "2026-12-05 20:30", "tomorrow 7:30pm"');
  const n = wall(now, zone);
  const reference = new Date(n.y, n.m - 1, n.d, n.h, n.min);
  const [found] = chrono.parse(input.trim(), reference, { forwardDate: opts.forward });
  if (!found) throw bad();
  const start = found.start;
  if (opts.needTime && !start.isCertain('hour')) throw new KeelError(`"${input}" has no time of day.`, 'Add one, for example "sat 9am".');
  const hour = start.isCertain('hour') ? start.get('hour')! : 12;
  const minute = start.isCertain('hour') ? (start.get('minute') ?? 0) : 0;
  const [y, m, d] = [start.get('year')!, start.get('month')!, start.get('day')!];
  // A zone written inside the text ("9am CST") wins over the zone given beside it.
  const written = start.isCertain('timezoneOffset') ? start.get('timezoneOffset') : null;
  const instant = written === null ? fromWall(y, m, d, hour, minute, zone) : new Date(Date.UTC(y, m - 1, d, hour, minute) - written * 60_000);
  return instant.toISOString();
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The calendar day of an instant in `zone`. */
export function dayIn(iso: string, zone: string = localZone()): string {
  const w = wall(new Date(iso), zone);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`;
}

/** "Sat 5 Dec 20:30" in `zone`. */
export function formatWhen(iso: string, today: string, zone: string = localZone()): string {
  const w = wall(new Date(iso), zone);
  return `${formatDay(dayIn(iso, zone), today)} ${pad(w.h)}:${pad(w.min)}`;
}

/** "Chicago" from America/Chicago. */
export const zoneLabel = (zone: string) => zone.split('/').pop()!.replace(/_/g, ' ');

/** Your time, with theirs beside it when their zone shows a different clock. */
export function bothTimes(iso: string, today: string, theirs: string | null | undefined): string {
  const mine = formatWhen(iso, today);
  if (!theirs) return mine;
  const other = formatWhen(iso, today, theirs);
  return other === mine ? mine : `${mine} (${other} ${zoneLabel(theirs)})`;
}

/** The same wall-clock time on another day, in the local zone. Used when a due date moves. */
export function moveToDay(iso: string, day: string): string {
  const old = new Date(iso);
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!, old.getHours(), old.getMinutes()).toISOString();
}

export const localDay = (iso: string) => ymd(new Date(iso));
