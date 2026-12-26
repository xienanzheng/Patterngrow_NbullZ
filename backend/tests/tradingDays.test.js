import { describe, expect, it } from 'vitest';
import { addTradingDays, isFinishedSession, usMarketHolidays } from '../utils/tradingDays.js';

describe('US trading calendar', () => {
  it.each([
    [2026, ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25']],
    [2027, ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24']],
    // New Year's Day 2028 is a Saturday, which the exchange does not make up.
    [2028, ['01-17', '02-21', '04-14', '05-29', '06-19', '07-04', '09-04', '11-23', '12-25']],
  ])('has the published NYSE holidays of %i', (year, days) => {
    expect([...usMarketHolidays(year)].sort()).toEqual(days.map((day) => `${year}-${day}`));
  });

  it('skips weekends and holidays', () => {
    const next = (count) => addTradingDays('2026-12-24', count);
    // Christmas Day is a Friday and New Year's Day too.
    expect([1, 2, 3, 4, 5].map(next)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04']);
    // Sessions: December 4, January 19 (20 weekdays from the 4th less one), February 19, March 1 to 19 15,
    // which makes 57, then March 22, 23 and 24.
    expect(next(60)).toBe('2027-03-24');
  });

  it('keeps the Friday before a Saturday New Year open', () => {
    expect(addTradingDays('2027-12-30', 1)).toBe('2027-12-31');
  });

  it.each(['Europe/London', 'UTC', null])('counts plain weekdays where the holidays are not known (%s)', (zone) => {
    expect(addTradingDays('2026-12-24', 2, zone)).toBe('2026-12-28');
  });
});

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
