import { describe, expect, it } from 'vitest';
import { parseSwiggyDate, parseZomatoDate } from '../src/lib/datetime';

describe('parseZomatoDate', () => {
  it('parses a PM time', () => {
    expect(parseZomatoDate('December 10, 2026 at 8:45 PM')).toBe('2026-12-10T20:45:00+05:30');
  });

  it('parses a 12 AM (midnight) time', () => {
    expect(parseZomatoDate('January 1, 2026 at 12:00 AM')).toBe('2026-01-01T00:00:00+05:30');
  });

  it('returns null for an unparseable string', () => {
    expect(parseZomatoDate('not a date')).toBeNull();
  });
});

describe('parseSwiggyDate', () => {
  it('parses and attaches the +05:30 offset', () => {
    expect(parseSwiggyDate('2026-12-15 20:30:00')).toBe('2026-12-15T20:30:00+05:30');
  });

  it('returns null for an unparseable string', () => {
    expect(parseSwiggyDate('15/12/2026')).toBeNull();
  });
});
