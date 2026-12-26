import { describe, expect, it } from 'vitest';
import { isFinishedSession } from '../utils/tradingDays.js';

// In December New York is five hours behind UTC and Tokyo nine ahead.
describe('isFinishedSession', () => {
  const newYork = { date: '2026-12-23T14:30:00.000Z', datePrecision: 'timestamp', exchangeTimezone: 'America/New_York' };
  const tokyo = { date: '2026-12-23T00:00:00.000Z', datePrecision: 'timestamp', exchangeTimezone: 'Asia/Tokyo' };

  it.each([
    ['during US trading', newYork, '2026-12-23T20:59:00Z', false],
    ['just after the US close, when prices may still be late', newYork, '2026-12-23T21:10:00Z', false],
    ['after the US close', newYork, '2026-12-23T21:20:00Z', true],
    ['in the evening in New York, already the next day in UTC', newYork, '2026-12-24T03:00:00Z', true],
    ['the next morning', newYork, '2026-12-24T14:00:00Z', true],
    ['a date-only bar after the US close', { ...newYork, date: '2026-12-23T00:00:00.000Z', datePrecision: 'date' }, '2026-12-23T22:00:00Z', true],
    ['the same day on another exchange, whose hours are not known here', tokyo, '2026-12-23T14:00:00Z', false],
    ['the next day on another exchange', tokyo, '2026-12-23T15:30:00Z', true],
    ['an unknown exchange', { ...newYork, exchangeTimezone: null }, '2027-01-05T00:00:00Z', false],
  ])('%s', (_label, bar, now, finished) => {
    expect(isFinishedSession(bar, new Date(now))).toBe(finished);
  });
});
