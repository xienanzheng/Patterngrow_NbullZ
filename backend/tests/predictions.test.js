import { describe, expect, it } from 'vitest';
import {
  EVALUATED_METHODS, fitAR, FORECAST_MODEL, MIN_FORECAST_DAYS, predictFuturePrices, resolveForecastModel, solveLinearSystem,
} from '../utils/predictions.js';

const seeded = (seed) => {
  let v = seed;
  return () => {
    v = (v * 16807) % 2147483647;
    return (v - 1) / 2147483646;
  };
};

describe('solveLinearSystem', () => {
  it('solves a 2x2 system', () => {
    const x = solveLinearSystem([[2, 1], [1, 3]], [5, 10]);
    expect(x[0]).toBeCloseTo(1, 6);
    expect(x[1]).toBeCloseTo(3, 6);
  });

  it('returns null on a singular matrix', () => {
    expect(solveLinearSystem([[1, 1], [2, 2]], [1, 2])).toBeNull();
  });
});

describe('fitAR', () => {
  it('recovers phi≈0.5 from a synthetic AR(1) series', () => {
    const rand = seeded(42);
    const series = [0];
    for (let i = 1; i < 300; i += 1) {
      series.push(0.5 * series[i - 1] + (rand() - 0.5) * 0.02);
    }
    const fit = fitAR(series, 1);
    expect(fit.coefficients[0]).toBeGreaterThan(0.35);
    expect(fit.coefficients[0]).toBeLessThan(0.65);
  });
});

// A New York session, weekdays only, counted from Monday 6 January 2025.
const session = (i) => ({
  date: new Date(Date.UTC(2025, 0, 6 + 7 * Math.floor(i / 5) + (i % 5), 14, 30)).toISOString(),
  datePrecision: 'timestamp', exchangeTimezone: 'America/New_York',
});
const LATER = new Date('2026-12-24T22:00:00Z');

/** Made-up prices from plain arithmetic, so that Python makes the same ones to the last bit. */
function priced({ seed, size, gap = 0, fallAt = null, holes = false, days = 251 }) {
  const random = seeded(seed);
  let close = 100;
  return Array.from({ length: days }, (_, i) => {
    const open = close * (i === fallAt ? 0.1 : 1) * (1 + gap * (2 * random() - 1));
    close = open * (1 + size * (2 * random() - 1));
    const high = Math.max(open, close) * (1 + (size * random()) / 2);
    const low = Math.min(open, close) * (1 - (size * random()) / 2);
    return { ...session(i), open, high: holes && i % 7 === 3 ? null : high, low: holes && i % 11 === 5 ? null : low, close };
  });
}

const CALM = { seed: 1, size: 0.005 };
// What the Python version scored in docs/forecast-test.md gives for these prices: the last price, both ends of the
// 80% range after 1, 5, 20 and 60 days, and the sum of all sixty upper ends, which covers the days between.
const REFERENCE = [
  ['calm', CALM, 102.31005424351002,
    [101.99298419320378, 101.4586456241217, 100.53639404561831, 99.18664801276827],
    [102.62810998334773, 103.16860761268985, 104.11500530405351, 105.53181712484633], 6266.460529436154],
  ['volatile', { seed: 2, size: 0.08, gap: 0.02 }, 40.95940196809063,
    [38.13612672961027, 34.93875600626033, 29.621067078104332, 23.340735260760614],
    [43.99168854977139, 48.01752556052715, 56.6378181164091, 71.87745333815828], 3619.0584919967887],
  ['gapped', { seed: 3, size: 0.004, gap: 0.06 }, 38.0540773313117,
    [37.35256368560044, 36.28718781067846, 34.108141957434285, 30.9581369197016],
    [38.76876601366199, 39.90699993321902, 42.45651385363187, 46.77648416936484], 2610.204918228715],
  ['flat', { seed: 4, size: 0 }, 100,
    [99.9000499833375, 99.9000499833375, 99.9000499833375, 99.9000499833375],
    [100.10005001667083, 100.10005001667083, 100.10005001667083, 100.10005001667083], 6006.003001000251],
  ['one with missing highs and lows', { seed: 5, size: 0.02, holes: true }, 86.9969261248529,
    [85.88869074826704, 84.4470669108055, 81.3773653087622, 76.82853970882019],
    [88.11946123798401, 89.62377773483905, 93.00454894867664, 98.51111558097502], 5659.789142585768],
  // The fall two days ago outweighs all else at first, so the range stops widening after nine more days.
  ['one after a 90% fall', { seed: 6, size: 0.02, fallAt: 248 }, 10.993367310044038,
    [8.104294190929426, 5.903014143049837, 5.6724614874146075, 5.6724614874146075],
    [14.912356581133063, 20.473290743481886, 21.305411254299713, 21.305411254299713], 1262.4103536166735],
];

describe('predictFuturePrices', () => {
  it.each(REFERENCE)('gives a %s series the numbers of the tested Python version', (_label, series, last, lower, upper, sum) => {
    const forecast = predictFuturePrices(priced(series), 60, LATER);
    expect(forecast).toHaveLength(60);
    expect(forecast.every((point) => point.value === last)).toBe(true);
    const near = (actual, expected) => expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-9);
    [1, 5, 20, 60].forEach((day, i) => {
      near(forecast[day - 1].lower, lower[i]);
      near(forecast[day - 1].upper, upper[i]);
    });
    near(forecast.reduce((total, point) => total + point.upper, 0), sum);
  });

  it.each(REFERENCE)('keeps every range of a %s series above 0, in order and never narrower further out', (_label, series) => {
    const forecast = predictFuturePrices(priced(series), 60, LATER);
    forecast.forEach((point, i) => {
      const edges = [point.lower95, point.lower, point.lower68, point.value, point.upper68, point.upper, point.upper95];
      expect(edges.every((edge) => Number.isFinite(edge) && edge > 0)).toBe(true);
      for (let k = 1; k < edges.length; k += 1) expect(edges[k]).toBeGreaterThan(edges[k - 1]);
      const before = forecast[i - 1] ?? point;
      for (const edge of ['lower95', 'lower', 'lower68']) expect(point[edge]).toBeLessThanOrEqual(before[edge]);
      for (const edge of ['upper68', 'upper', 'upper95']) expect(point[edge]).toBeGreaterThanOrEqual(before[edge]);
    });
  });

  it('scales the 80% range to 68 and 95%', () => {
    const { value, ...edges } = predictFuturePrices(priced(CALM), 60, LATER).at(-1);
    const width = (edge) => Math.log(edges[edge] / value);
    expect(width('upper68') / width('upper')).toBeCloseTo(0.994 / 1.282, 12);
    expect(width('lower68') / width('lower')).toBeCloseTo(0.994 / 1.282, 12);
    expect(width('upper95') / width('upper')).toBeCloseTo(1.960 / 1.282, 12);
    expect(width('lower95') / width('lower')).toBeCloseTo(1.960 / 1.282, 12);
  });

  it('drops days without a price before anything else', () => {
    const bars = priced(CALM);
    const blank = (i, close) => ({ ...bars[i], high: 900, low: 1, close });
    const gappy = [...bars.slice(0, 100), blank(100, null), blank(100, 0), ...bars.slice(100), blank(250, null)];
    expect(predictFuturePrices(gappy, 60, LATER)).toEqual(predictFuturePrices(bars, 60, LATER));
  });

  it('reads a fund priced once a day by its closing prices, because its high and low say nothing', () => {
    const closes = priced({ seed: 7, size: 0.01 }).map((bar) => ({ ...bar, open: null, high: null, low: null }));
    const oncePriced = closes.map((bar) => ({ ...bar, open: bar.close, high: bar.close, low: bar.close }));
    expect(predictFuturePrices(oncePriced, 60, LATER)).toEqual(predictFuturePrices(closes, 60, LATER));
  });

  it('starts from the price of a session still trading, but measures finished days only', () => {
    const bars = priced(CALM);
    // Tuesday 23 December 2025 opens after 251 sessions and has fallen by a quarter at noon.
    const today = { ...session(251), open: 100, high: 104, low: 74, close: 75 };
    expect(today.date).toBe('2025-12-23T14:30:00.000Z');
    const open = predictFuturePrices([...bars, today], 60, new Date('2025-12-23T17:00:00Z'));
    const yesterday = predictFuturePrices(bars, 60, LATER);
    open.forEach((point, i) => {
      expect(point.value).toBe(75);
      expect(point.upper / 75).toBeCloseTo(yesterday[i].upper / yesterday[i].value, 12);
      expect(point.lower / 75).toBeCloseTo(yesterday[i].lower / yesterday[i].value, 12);
    });
    // The next session after the one still open.
    expect(open[0].date).toBe('2025-12-24');
    // Once it has closed the fall counts.
    const closed = predictFuturePrices([...bars, today], 60, new Date('2025-12-23T22:00:00Z'));
    expect(closed[0].upper).toBeGreaterThan(open[0].upper * 1.05);
  });

  it('needs 126 finished days', () => {
    expect(MIN_FORECAST_DAYS).toBe(126);
    const bars = priced({ ...CALM, days: 126 });
    const newest = Date.parse(bars.at(-1).date);
    expect(predictFuturePrices(bars.slice(1), 60, LATER)).toEqual([]);
    expect(predictFuturePrices(bars, 60, LATER)).toHaveLength(60);
    expect(predictFuturePrices(bars, 60, new Date(newest + 3_600_000))).toEqual([]);
    expect(predictFuturePrices([], 60, LATER)).toEqual([]);
  });

  it.each([
    ['a US stock over Christmas', 'America/New_York', '2026-12-24T14:30:00.000Z', ['2026-12-28', '2026-12-29']],
    ['a London stock by weekdays', 'Europe/London', '2026-12-24T08:00:00.000Z', ['2026-12-25', '2026-12-28']],
    // A Sydney session starts at 23:00 UTC of the day before, so this bar is 22 December, a Tuesday.
    ['a Sydney stock from its own calendar day', 'Australia/Sydney', '2026-12-21T23:00:00.000Z', ['2026-12-23', '2026-12-24']],
  ])('dates the forecast of %s', (_label, exchangeTimezone, date, expected) => {
    const bars = priced(CALM).map((bar) => ({ ...bar, exchangeTimezone }));
    // A last bar without a price does not move the start.
    const history = [...bars.slice(0, -1), { ...bars.at(-1), date }, { ...bars.at(-1), date: '2026-12-30T14:30:00.000Z', close: null }];
    expect(predictFuturePrices(history, 2, LATER).map((point) => point.date)).toEqual(expected);
  });

  it('gives Bitcoin, which has a price every day, one step a day', () => {
    const bitcoin = Array.from({ length: 366 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 11, 26 + i)).toISOString(), datePrecision: 'timestamp', exchangeTimezone: 'UTC', close: 90_000 + i,
    }));
    expect(bitcoin.at(-1).date).toBe('2026-12-26T00:00:00.000Z');
    const dates = predictFuturePrices(bitcoin, 60, LATER).map((point) => point.date);
    // 5 days are left in December and 31 in January, which makes 36; day 60 is 24 February.
    expect([dates[0], dates[5], dates[59]]).toEqual(['2026-12-27', '2027-01-01', '2027-02-24']);
  });
});

describe('model names', () => {
  it('reads every retired name as the one model there is', () => {
    expect(FORECAST_MODEL).toBe('steady');
    for (const name of ['steady', 'drift', 'ar', 'montecarlo', 'simple', 'arima', 'holt', 'prophet']) {
      expect(resolveForecastModel(name)).toBe('steady');
    }
    expect(resolveForecastModel('lstm')).toBe('lstm');
    expect(resolveForecastModel(null)).toBeNull();
  });

  it('compares it with the two old methods', () => {
    expect(Object.entries(EVALUATED_METHODS).map(([id, { label }]) => [id, label])).toEqual([
      ['steady', 'Last price kept (used now)'],
      ['drift', 'One-year trend (old method)'],
      ['ar', 'Autoregression (old method)'],
    ]);
  });

  it('keeps the arithmetic of the old methods', () => {
    // Every return is 0.1%, so both continue it: day 5 is exp(0.005) above the last price.
    const rising = Array.from({ length: 150 }, (_, i) => ({ ...session(i), close: 100 * Math.exp(0.001 * i) }));
    const last = rising.at(-1).close;
    for (const method of ['drift', 'ar']) {
      const path = EVALUATED_METHODS[method].predict(rising, 5);
      expect(path).toHaveLength(5);
      expect(path[4] / last).toBeCloseTo(Math.exp(0.005), 9);
    }
    expect(EVALUATED_METHODS.steady.predict(rising, 5)).toEqual(Array(5).fill(last));
  });
});
