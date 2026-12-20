const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** "December 20, 2026 at 3:45 PM" (IST) -> "2026-12-20T15:45:00+05:30". Null if unparseable. */
export function parseZomatoDate(input: string): string | null {
  const m = /^(\w+)\s+(\d{1,2}),\s*(\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(input.trim());
  if (!m) return null;
  const monthIndex = MONTHS.indexOf(m[1].toLowerCase());
  if (monthIndex === -1) return null;
  const day = Number(m[2]);
  const year = Number(m[3]);
  let hour = Number(m[4]) % 12;
  if (/pm/i.test(m[6])) hour += 12;
  const minute = Number(m[5]);
  return `${year}-${pad(monthIndex + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+05:30`;
}

/** "2026-12-20 15:45:00" (IST) -> "2026-12-20T15:45:00+05:30". Null if unparseable. */
export function parseSwiggyDate(input: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(input.trim());
  if (!m) return null;
  return `${m[1]}T${m[2]}+05:30`;
}

/** Epoch ms (UTC) -> IST wall-clock ISO string with the +05:30 offset. Null if not finite. */
export function epochMsToIst(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const d = new Date(ms + IST_OFFSET_MS);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`
  );
}

/** ISO-8601 (e.g. "2026-12-20T15:45:00.000Z" or with an offset) -> IST ISO string with +05:30. Null if unparseable. */
export function parseIsoToIst(input: string): string | null {
  const ms = Date.parse(input);
  return Number.isFinite(ms) ? epochMsToIst(ms) : null;
}

/**
 * Finds "placed on Sun, 13 Sep'26, 9:58 PM" (IST) anywhere in `haystack` and
 * returns "2026-09-13T21:58:00+05:30". Null if no such substring is found —
 * Blinkit's list has no date at all, so the year is never guessed.
 */
export function parseBlinkitPlacedOn(haystack: string): string | null {
  const m = /placed on \w{3},\s*(\d{1,2})\s+(\w{3})'(\d{2}),\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(haystack);
  if (!m) return null;
  const monthIndex = MONTHS.findIndex((month) => month.startsWith(m[2].toLowerCase()));
  if (monthIndex === -1) return null;
  const day = Number(m[1]);
  const year = 2000 + Number(m[3]);
  let hour = Number(m[4]) % 12;
  if (/pm/i.test(m[6])) hour += 12;
  const minute = Number(m[5]);
  return `${year}-${pad(monthIndex + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+05:30`;
}
