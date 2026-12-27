import { describe, expect, it } from 'vitest';
import {
  addTradingDays, finishedSessions, holidaysKnown, isFinishedSession, tradingCalendar, usMarketHolidays, usMarketOpen,
} from '../utils/tradingDays.js';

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

  it('counts the holidays for Cboe too, whose indices are dated in Chicago', () => {
    expect(addTradingDays('2026-12-24', 2, 'America/Chicago')).toBe('2026-12-29');
    expect(holidaysKnown('America/Chicago')).toBe(true);
  });

  it.each(['Europe/London', 'UTC', null])('counts plain weekdays where the holidays are not known (%s)', (zone) => {
    expect(addTradingDays('2026-12-24', 2, zone)).toBe('2026-12-28');
    expect(holidaysKnown(zone)).toBe(false);
  });
});

// New York is five hours behind UTC in winter and four in summer.
describe('usMarketOpen', () => {
  it.each([
    ['a Monday', '2026-12-28T14:30:00Z', '2026-12-28T21:00:00Z'],
    ['a Monday when New York has changed its clocks and Europe has not', '2026-03-09T13:30:00Z', '2026-03-09T20:00:00Z'],
    ['a Friday when Europe has changed its clocks back and New York has not', '2026-10-30T13:30:00Z', '2026-10-30T20:00:00Z'],
    ['24 December', '2026-12-24T14:30:00Z', '2026-12-24T18:00:00Z'],
    ['the Friday after Thanksgiving', '2026-11-27T14:30:00Z', '2026-11-27T18:00:00Z'],
    ['3 July', '2025-07-03T13:30:00Z', '2025-07-03T17:00:00Z'],
    ['the day before Thanksgiving, which is a whole one', '2026-11-25T14:30:00Z', '2026-11-25T21:00:00Z'],
    ['31 December, which is a whole one', '2026-12-31T14:30:00Z', '2026-12-31T21:00:00Z'],
  ])('on %s from the first minute to the last', (_day, opens, closes) => {
    const [first, end] = [Date.parse(opens), Date.parse(closes)];
    expect([first - 1, first, end - 1, end].map((time) => usMarketOpen(new Date(time)))).toEqual([false, true, true, false]);
  });

  it.each([
    ['a Saturday', '2026-12-26'], ['a Sunday', '2026-12-27'], ['Christmas Day', '2026-12-25'],
    ['3 July when it is the holiday itself', '2026-07-03'], ['24 December when it is the holiday itself', '2027-12-24'], ['3 July on a Saturday', '2027-07-03'],
  ])('at no hour of %s', (_day, date) => {
    const hours = Array.from({ length: 24 }, (_, hour) => new Date(Date.parse(`${date}T05:00:00Z`) + hour * 3_600_000));
    expect(hours.filter(usMarketOpen)).toEqual([]);
  });
});

describe('tradingCalendar', () => {
  // 70 days up to Thursday 24 December 2026, so ten of each weekday. 0 is Sunday.
  const tenWeeks = (open, exchangeTimezone) => Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 9, 16 + i)))
    .filter((date) => open.includes(date.getUTCDay()))
    .map((date) => ({ date: date.toISOString(), datePrecision: 'date', exchangeTimezone }));
  const next = (bars) => [1, 2, 3].map((count) => addTradingDays('2026-12-24', count, tradingCalendar(bars)));

  it('counts every day for crypto, also when the source gives no time zone', () => {
    for (const zone of ['UTC', null]) {
      expect(next(tenWeeks([0, 1, 2, 3, 4, 5, 6], zone))).toEqual(['2026-12-25', '2026-12-26', '2026-12-27']);
      expect(holidaysKnown(tradingCalendar(tenWeeks([0, 1, 2, 3, 4, 5, 6], zone)))).toBe(true);
    }
  });

  it('follows the exchange for a stock', () => {
    expect(next(tenWeeks([1, 2, 3, 4, 5], 'America/New_York'))).toEqual(['2026-12-28', '2026-12-29', '2026-12-30']);
    expect(next(tenWeeks([1, 2, 3, 4, 5], undefined))).toEqual(['2026-12-25', '2026-12-28', '2026-12-29']);
  });

  it('does not take an exchange for crypto because it opens on Sundays, or on one Saturday', () => {
    const riyadh = tenWeeks([0, 1, 2, 3, 4], 'Asia/Riyadh');
    const mumbai = tenWeeks([1, 2, 3, 4, 5], 'Asia/Kolkata');
    mumbai.splice(10, 0, { ...mumbai[0], date: '2026-10-31T00:00:00.000Z' });
    for (const bars of [riyadh, mumbai]) expect(next(bars)).toEqual(['2026-12-25', '2026-12-28', '2026-12-29']);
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

describe('finishedSessions', () => {
  it('leaves out the newest bar while its session is open', () => {
    const bars = ['2026-01-09', '2026-01-12'].map((day) => ({
      date: `${day}T14:30:00.000Z`, datePrecision: 'timestamp', exchangeTimezone: 'America/New_York',
    }));
    expect(finishedSessions(bars, new Date('2026-01-12T18:00:00Z'))).toEqual([bars[0]]);
    expect(finishedSessions(bars, new Date('2026-01-12T22:00:00Z'))).toEqual(bars);
    expect(finishedSessions([])).toEqual([]);
  });
});
