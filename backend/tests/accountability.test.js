import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchSnapshots, gradeSnapshots } from '../utils/accountability.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { addTradingDays } from '../utils/tradingDays.js';

afterEach(() => vi.restoreAllMocks());

describe('addTradingDays', () => {
  it('adds weekdays across weekends and month boundaries', () => {
    expect(addTradingDays('2026-01-30', 5)).toBe('2026-02-06');
  });

  it('does not count a weekend toward the horizon', () => {
    expect(addTradingDays('2026-01-31', 1)).toBe('2026-02-02');
  });
});

/** Every weekday session from one day to another at a close of 100, except where `closes` says otherwise. */
function daily(from, to, closes = {}, { splits = [], exchangeTimezone = 'America/New_York', opensUtc = 14.5, weekends = false } = {}) {
  const bars = [];
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86_400_000) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (!weekends && [0, 6].includes(new Date(time).getUTCDay())) continue;
    const date = new Date(time + opensUtc * 3_600_000).toISOString();
    bars.push({ date, close: day in closes ? closes[day] : 100, exchangeTimezone, datePrecision: 'timestamp' });
  }
  return Object.defineProperty(bars, 'splits', { value: splits });
}

const saved = (snapshot_date, change = {}) => ({
  snapshot_date, forecast_model: 'drift', horizon: 5, last_close: 100, base: 110, lower: 95, upper: 120, ...change,
});
const LATER = new Date('2026-12-24T22:00:00Z');

describe('gradeSnapshots', () => {
  it('grades each forecast on its own date and sums up each model by itself', () => {
    // Monday 5 January + 5 sessions = Monday the 12th; the 12th + 5 = Tuesday the 20th, because Monday the
    // 19th is a US holiday; Tuesday the 6th + 5 = the 13th.
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': 108, '2026-01-13': 97, '2026-01-20': 92 });
    const { rows, models } = gradeSnapshots([
      saved('2026-01-12', { base: 105 }),
      saved('2026-01-06', { base: 104 }),
      saved('2026-01-05'),
      saved('2026-01-05', { forecast_model: 'holt', base: 90 }),
    ], history, LATER);

    expect(rows.map(({ snapshotDate, targetDate, model, actual, inBand, directionHit }) => (
      [snapshotDate, targetDate, model, actual, inBand, directionHit]))).toEqual([
      ['2026-01-12', '2026-01-20', 'drift', 92, false, false],
      ['2026-01-06', '2026-01-13', 'drift', 97, true, false],
      ['2026-01-05', '2026-01-12', 'drift', 108, true, true],
      ['2026-01-05', '2026-01-12', 'holt', 108, true, false],
    ]);
    expect(models).toEqual({
      drift: { graded: 3, bandHitRate: 2 / 3, directionHitRate: 1 / 3, upShare: 1 / 3 },
      // Holt is retired, but the forecasts it already made still count.
      holt: { graded: 1, bandHitRate: 1, directionHitRate: 0, upShare: 1 },
    });
  });

  it('makes no direction call for a forecast that keeps the last price', () => {
    // The 12th is at 108, up 8% and inside the range; the 13th is at 90, below it.
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': 108, '2026-01-13': 90 });
    const flat = { forecast_model: 'steady', base: 100 };
    const { rows, models } = gradeSnapshots([saved('2026-01-06', flat), saved('2026-01-05', flat), saved('2026-01-05')], history, LATER);
    expect(rows.map((row) => [row.model, row.actual, row.inBand, row.directionHit])).toEqual([
      ['steady', 90, false, null], ['steady', 108, true, null], ['drift', 108, true, true],
    ]);
    expect(models.steady).toEqual({ graded: 2, bandHitRate: 1 / 2, directionHitRate: null, upShare: null });
  });

  it('leaves that forecast out of the direction rate of a model that usually makes a call', () => {
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': 108, '2026-01-13': 90 });
    const { models } = gradeSnapshots([saved('2026-01-06', { base: 100 }), saved('2026-01-05')], history, LATER);
    expect(models.drift).toEqual({ graded: 2, bandHitRate: 1 / 2, directionHitRate: 1, upShare: 1 });
  });

  it('lists the newest forecast first, whatever the order of the models', () => {
    const { rows } = gradeSnapshots([
      saved('2026-01-07'), saved('2026-01-05'), saved('2026-01-08', { forecast_model: 'ar' }), saved('2026-01-06', { forecast_model: 'ar' }),
    ], daily('2026-01-02', '2026-01-30'), LATER);
    expect(rows.map((row) => row.snapshotDate)).toEqual(['2026-01-08', '2026-01-07', '2026-01-06', '2026-01-05']);
  });

  it('counts a forecast saved again over a weekend or a holiday once', () => {
    // Older rows carry the day they were saved. Prices of Friday the 16th were the latest until Tuesday
    // the 20th: the 17th and 18th are a weekend and the 19th is a holiday, for which Yahoo has no bar.
    const history = daily('2026-01-02', '2026-01-30');
    history.splice(history.findIndex((bar) => bar.date.startsWith('2026-01-19')), 1);
    const { rows, models } = gradeSnapshots(['2026-01-20', '2026-01-19', '2026-01-18', '2026-01-17', '2026-01-16']
      .map((date) => saved(date)), history, LATER);
    // The 16th + 5 sessions = the 26th (20, 21, 22, 23, 26).
    expect(rows.map((row) => [row.snapshotDate, row.targetDate])).toEqual([['2026-01-20', '2026-01-27'], ['2026-01-16', '2026-01-26']]);
    expect(models.drift.graded).toBe(2);
  });

  describe('after a stock split', () => {
    // Saved at 1200 a share, then ten shares for one: today's prices are a tenth of those.
    const before = saved('2026-01-05', { last_close: 1200, base: 1230, lower: 1000, upper: 1500 });
    const split = (day, ratio = 10) => ({ date: `${day}T14:30:00.000Z`, ratio });
    const grade = (splits, snapshot = before) => gradeSnapshots([snapshot],
      daily('2026-01-02', '2026-02-27', { '2026-01-12': 122.88 }, { splits }), LATER).rows[0];

    it('puts the saved prices in today\'s shares', () => {
      expect(grade([split('2026-01-08')])).toMatchObject({
        lastClose: 120, base: 123, lower: 100, upper: 150, actual: 122.88, inBand: true, directionHit: true,
      });
    });

    it('does so for a split after the target date too, because Yahoo restates every earlier price', () => {
      expect(grade([split('2026-02-10')])).toMatchObject({ lastClose: 120, inBand: true });
      // Two for one and then five for one make ten; one for ten undoes a ten for one.
      expect(grade([split('2026-01-08', 2), split('2026-02-10', 5)])).toMatchObject({ lastClose: 120 });
      expect(grade([split('2026-01-08', 10), split('2026-02-10', 0.1)])).toMatchObject({ lastClose: 1200 });
    });

    it('leaves alone a forecast made from prices of the split day or later', () => {
      const after = saved('2026-01-05', { last_close: 120, base: 123, lower: 100, upper: 150 });
      expect(grade([split('2026-01-05')], after)).toMatchObject({ lastClose: 120, base: 123, inBand: true });
    });
  });

  it.each([null, 0])('waits for the next price when the close of the target day is missing (%s)', (missing) => {
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': missing, '2026-01-13': 104 });
    expect(gradeSnapshots([saved('2026-01-05')], history, LATER).rows[0])
      .toMatchObject({ targetDate: '2026-01-12', actualDate: '2026-01-13', actual: 104, inBand: true });
  });

  it('grades only after the target session has closed', () => {
    // The price is 94 at 11:00 in New York, below the range, and 102 at the close.
    const open = daily('2026-01-02', '2026-01-12', { '2026-01-12': 94 });
    const during = gradeSnapshots([saved('2026-01-05')], open, new Date('2026-01-12T16:00:00Z'));
    expect(during).toEqual({ rows: [], models: {} });
    const closed = daily('2026-01-02', '2026-01-12', { '2026-01-12': 102 });
    expect(gradeSnapshots([saved('2026-01-05')], closed, new Date('2026-01-12T21:30:00Z')).rows[0])
      .toMatchObject({ actual: 102, inBand: true, directionHit: true });
  });

  it('skips a forecast from before the first price, whose later splits are not all known', () => {
    expect(gradeSnapshots([saved('2025-12-31')], daily('2026-01-02', '2026-01-30'), LATER).rows).toEqual([]);
  });

  it('leaves a range that was never saved and a price that did not move ungraded', () => {
    const [row] = gradeSnapshots([saved('2026-01-05', { lower: null, upper: null })], daily('2026-01-02', '2026-01-30'), LATER).rows;
    expect(row).toMatchObject({ lower: null, upper: null, inBand: null, actual: 100, directionHit: null });
  });

  it('dates forecasts by the calendar they were made with', () => {
    // From Friday 16 January, one session on. London is open on Monday the 19th, a US holiday. The site
    // counts weekdays there; the daily job uses the US calendar for every stock.
    const history = daily('2026-01-02', '2026-01-30', {}, { exchangeTimezone: 'Europe/London', opensUtc: 8 });
    const { rows } = gradeSnapshots([
      saved('2026-01-16', { horizon: 1 }), saved('2026-01-16', { horizon: 1, forecast_model: 'timesfm-2.5' }),
    ], history, LATER);
    expect(rows.map((row) => [row.model, row.targetDate])).toEqual([['drift', '2026-01-19'], ['timesfm-2.5', '2026-01-20']]);
  });

  it('counts every day for crypto, except for the daily job, which uses the US calendar', () => {
    // From Friday 2 January, five days on is Wednesday the 7th; five US sessions on is Friday the 9th.
    const history = daily('2026-01-01', '2026-01-31', { '2026-01-07': 108, '2026-01-09': 96 },
      { exchangeTimezone: 'UTC', opensUtc: 0, weekends: true });
    const { rows } = gradeSnapshots([saved('2026-01-02'), saved('2026-01-02', { forecast_model: 'timesfm-2.5' })], history, LATER);
    expect(rows.map((row) => [row.model, row.targetDate, row.actualDate, row.actual])).toEqual([
      ['drift', '2026-01-07', '2026-01-07', 108], ['timesfm-2.5', '2026-01-09', '2026-01-09', 96],
    ]);
  });

  it('reads prices by the exchange\'s own day', () => {
    // A Sydney session starts at 23:00 UTC of the day before, so the bar of Monday the 12th says the 11th.
    const history = daily('2026-01-02', '2026-01-30', { '2026-01-12': 108 }, { exchangeTimezone: 'Australia/Sydney', opensUtc: -1 });
    expect(history[6].date).toBe('2026-01-11T23:00:00.000Z');
    expect(gradeSnapshots([saved('2026-01-05')], history, LATER).rows[0])
      .toMatchObject({ snapshotDate: '2026-01-05', targetDate: '2026-01-12', actualDate: '2026-01-12', actual: 108 });
  });
});

describe('fetchSnapshots', () => {
  let table;
  beforeEach(() => {
    // Answers like the database: filters, sorts and only then limits.
    vi.spyOn(supabaseAdmin, 'from').mockImplementation((name) => {
      expect(name).toBe('forecast_log');
      let rows = [...table];
      const query = {
        select: () => query,
        eq: (column, value) => { rows = rows.filter((row) => row[column] === value); return query; },
        lte: (column, value) => { rows = rows.filter((row) => row[column] <= value); return query; },
        order: (column, { ascending }) => { rows.sort((a, b) => (ascending ? 1 : -1) * a[column].localeCompare(b[column])); return query; },
        limit: (count) => { rows = rows.slice(0, count); return query; },
        abortSignal: async () => ({ data: rows, error: null }),
      };
      return query;
    });
    // Models saved on every day from September 2025 on, as older versions did and crypto still does.
    const days = daily('2025-09-01', '2026-12-24', {}, { weekends: true }).map((bar) => bar.date.slice(0, 10));
    table = ['steady', 'timesfm-2.5', 'drift', 'ar', 'montecarlo']
      .flatMap((forecast_model) => days.map((day) => saved(day, { symbol: 'AAPL', forecast_model, horizon: 60 })));
  });

  it('takes the newest forecasts that can be due, and as many of every model', async () => {
    const rows = await fetchSnapshots('AAPL', { now: new Date('2026-12-24T22:00:00Z') });
    const byModel = Map.groupBy(rows, (row) => row.forecast_model);
    expect([...byModel].map(([model, list]) => [model, list.length])).toEqual([
      ['steady', 144], ['timesfm-2.5', 144], ['drift', 144], ['ar', 144], ['montecarlo', 144],
    ]);
    for (const list of byModel.values()) {
      // Crypto is due after 60 days: 24 December less 30 is 24 November, less 30 more is 25 October.
      expect(list[0].snapshot_date).toBe('2026-10-25');
      // Sixty US sessions are at least twelve weeks: 24 December less 84 days is 1 October. The 24 days from
      // 2 to 25 October must not crowd out the forecasts of a stock.
      expect(list.filter((row) => row.snapshot_date <= '2026-10-01')).toHaveLength(120);
    }
  });

  it('leaves out other stocks and forecasts of another length', async () => {
    table.push(saved('2026-09-01', { symbol: 'MSFT', horizon: 60 }), saved('2026-09-01', { symbol: 'AAPL', horizon: 5 }));
    const rows = await fetchSnapshots('AAPL', { now: new Date('2026-12-24T22:00:00Z') });
    expect(rows.every((row) => row.symbol === 'AAPL' && row.horizon === 60)).toBe(true);
    expect(await fetchSnapshots('NONE')).toEqual([]);
  });

  it('takes forecasts saved under a retired name too', async () => {
    const retired = ['holt', 'simple', 'arima', 'prophet'];
    table = retired.map((forecast_model) => saved('2026-09-01', { symbol: 'AAPL', forecast_model, horizon: 60 }));
    const rows = await fetchSnapshots('AAPL', { now: new Date('2026-12-24T22:00:00Z') });
    expect(rows.map((row) => row.forecast_model)).toEqual(retired);
  });

  it('fails when one model cannot be read, instead of reporting it as having no record', async () => {
    const working = supabaseAdmin.from.getMockImplementation();
    let calls = 0;
    supabaseAdmin.from.mockImplementation((name) => {
      calls += 1;
      const query = working(name);
      return calls === 2 ? Object.assign(query, { abortSignal: async () => ({ data: null, error: new Error('timeout') }) }) : query;
    });
    await expect(fetchSnapshots('AAPL')).rejects.toThrow('timeout');
  });
});
