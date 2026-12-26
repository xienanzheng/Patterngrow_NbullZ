import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fitAR, FORECAST_MODEL_IDS, predictFuturePrices, resolveForecastModel, solveLinearSystem,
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

afterEach(() => vi.restoreAllMocks());

describe('predictFuturePrices', () => {
  // The days of a stock, weekdays only, from Monday 6 January 2025.
  const weekday = (i) => new Date(Date.UTC(2025, 0, 6 + 7 * Math.floor(i / 5) + (i % 5))).toISOString();
  const points = Array.from({ length: 120 }, (_, i) => ({
    date: weekday(i),
    close: 100 * Math.exp(0.001 * i),
  }));

  it.each(FORECAST_MODEL_IDS)('%s returns bands with lower<value<upper', (model) => {
    const out = predictFuturePrices(points, 'sma', model, 20);
    expect(out).toHaveLength(20);
    out.forEach((p) => {
      expect(p.lower).toBeLessThan(p.value);
      expect(p.upper).toBeGreaterThan(p.value);
    });
  });

  it('uses trading weekdays for every forecast horizon', () => {
    const fridayPoints = points.slice(0, 85);
    expect(fridayPoints.at(-1).date).toBe('2025-05-02T00:00:00.000Z');
    const out = predictFuturePrices(fridayPoints, 'sma', 'drift', 3);

    expect(out.map((point) => point.date)).toEqual([
      '2025-05-05',
      '2025-05-06',
      '2025-05-07',
    ]);
    expect(out.every((point) => ![0, 6].includes(new Date(`${point.date}T00:00:00Z`).getUTCDay()))).toBe(true);
  });

  // Bars whose log returns alternate between +size and -size, ending on 100.
  const swinging = (returns, size) => Array.from({ length: returns + 1 }, (_, i) => ({
    date: weekday(i), close: 100 * Math.exp(i % 2 ? size : 0),
  }));

  it.each(FORECAST_MODEL_IDS)('%s widens every range with the distance and with a short history', (model) => {
    // T = 10 returns of +/-3% have mean 0 and variance 10 x 0.03^2 / 9 = 0.001. The forecast stays at 100 on even days.
    // Day 10: spread = sqrt(0.001 x 10 x (1 + 10/10)) = sqrt(0.02) = 0.141421
    //   68%: exp(0.994 x 0.141421) = exp(0.140573) = 1.150933
    //   80%: exp(1.282 x 0.141421) = exp(0.181302) = 1.198777
    //   95%: exp(1.960 x 0.141421) = exp(0.277186) = 1.319412
    // Day 60: spread = sqrt(0.001 x 60 x (1 + 60/10)) = sqrt(0.42) = 0.648074, so 80%: exp(0.830831) = 2.295225
    const out = predictFuturePrices(swinging(10, 0.03), 'sma', model, 60);
    const day10 = out[9];
    expect(day10.value).toBeCloseTo(100, 6);
    expect([day10.lower68, day10.upper68].map((v) => v.toFixed(2))).toEqual(['86.89', '115.09']);
    expect([day10.lower, day10.upper].map((v) => v.toFixed(2))).toEqual(['83.42', '119.88']);
    expect([day10.lower95, day10.upper95].map((v) => v.toFixed(2))).toEqual(['75.79', '131.94']);
    expect([out[59].lower, out[59].upper].map((v) => v.toFixed(2))).toEqual(['43.57', '229.52']);
  });

  it('keeps the 68% range inside the 80% one and that inside the 95% one for a very volatile stock', () => {
    // 8% a day. With percentages added and subtracted, the lower edges crossed above about 5.2% a day.
    for (const point of predictFuturePrices(swinging(250, 0.08), 'sma', 'drift', 60)) {
      const edges = [point.lower95, point.lower, point.lower68, point.value, point.upper68, point.upper, point.upper95];
      expect(edges[0]).toBeGreaterThan(0);
      expect(edges).toEqual([...edges].sort((a, b) => a - b));
    }
  });

  it('gives Monte Carlo the same 80% range as the other models', () => {
    // 60 returns of +/-2%: sigma = 0.02 x sqrt(60/59) = 0.020169. Day 60: spread = sigma x sqrt(60 x (1 + 60/60)) = 0.220937,
    // so half the 80% range is 1.282 x 0.220937 = 0.28324 in logs.
    vi.spyOn(Math, 'random').mockImplementation(seeded(11));
    // The average of 40 runs of 300 paths; one run alone is off by several percent by chance.
    const widths = Array.from({ length: 40 }, () => {
      const { lower, upper } = predictFuturePrices(swinging(60, 0.02), 'sma', 'montecarlo', 60).at(-1);
      return Math.log(upper / lower) / 2;
    });
    const width = widths.reduce((sum, value) => sum + value, 0) / widths.length;
    expect(Math.abs(width / 0.28324 - 1)).toBeLessThan(0.03);
  });

  it.each([
    ['a US stock over Christmas', 'America/New_York', '2026-12-24T14:30:00.000Z', ['2026-12-28', '2026-12-29']],
    ['a London stock by weekdays', 'Europe/London', '2026-12-24T08:00:00.000Z', ['2026-12-25', '2026-12-28']],
    // A Sydney session starts at 23:00 UTC of the day before, so this bar is 22 December, a Tuesday.
    ['a Sydney stock from its own calendar day', 'Australia/Sydney', '2026-12-21T23:00:00.000Z', ['2026-12-23', '2026-12-24']],
  ])('dates the forecast of %s', (_label, exchangeTimezone, date, expected) => {
    const bars = swinging(20, 0.01).map((bar) => ({ ...bar, exchangeTimezone, datePrecision: 'timestamp' }));
    // A last bar without a price does not move the start.
    const history = [...bars.slice(0, -1), { ...bars.at(-1), date }, { ...bars.at(-1), date: '2026-12-30T14:30:00.000Z', close: null }];
    for (const model of ['drift', 'montecarlo']) {
      expect(predictFuturePrices(history, 'sma', model, 2).map((point) => point.date)).toEqual(expected);
    }
  });

  it.each(['drift', 'ar', 'montecarlo'])('gives Bitcoin, which has a price every day, one %s step a day', (model) => {
    const bitcoin = Array.from({ length: 366 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 11, 26 + i)).toISOString(), datePrecision: 'timestamp', exchangeTimezone: 'UTC', close: 90_000 + i,
    }));
    expect(bitcoin.at(-1).date).toBe('2026-12-26T00:00:00.000Z');
    const dates = predictFuturePrices(bitcoin, 'sma', model, 60).map((point) => point.date);
    // 5 days are left in December and 31 in January, which makes 36; day 60 is 24 February.
    expect([dates[0], dates[5], dates[59]]).toEqual(['2026-12-27', '2027-01-01', '2027-02-24']);
  });

  it('uses true central 68%, 80%, and 95% Monte Carlo quantile bands', () => {
    const out = predictFuturePrices(points, 'sma', 'montecarlo', 5);
    const cloud = out.forecastCloud;

    expect(cloud).not.toBeNull();
    out.forEach((point, index) => {
      expect(point.lower68).toBe(cloud.p16[index]);
      expect(point.upper68).toBe(cloud.p84[index]);
      expect(point.lower).toBe(cloud.p10[index]);
      expect(point.upper).toBe(cloud.p90[index]);
      expect(point.lower95).toBe(cloud.p2_5[index]);
      expect(point.upper95).toBe(cloud.p97_5[index]);
      expect(point.lower95).toBeLessThanOrEqual(point.lower);
      expect(point.lower).toBeLessThanOrEqual(point.lower68);
      expect(point.lower68).toBeLessThanOrEqual(point.value);
      expect(point.value).toBeLessThanOrEqual(point.upper68);
      expect(point.upper68).toBeLessThanOrEqual(point.upper);
      expect(point.upper).toBeLessThanOrEqual(point.upper95);
    });
  });

  it('centres Monte Carlo on the average log return', () => {
    // Log returns alternate between +4.1% and -3.9%: average 0.1%, daily volatility exactly 4%.
    vi.spyOn(Math, 'random').mockImplementation(seeded(7));
    let logPrice = Math.log(100);
    const volatile = [{ date: '2025-01-01', close: 100 }];
    for (let i = 0; i < 250; i += 1) {
      logPrice += 0.001 + (i % 2 ? -0.04 : 0.04);
      volatile.push({ date: new Date(Date.UTC(2025, 0, 2 + i)).toISOString(), close: Math.exp(logPrice) });
    }
    // 40 runs of 300 paths; one run alone is off by about 2% by chance.
    const medians = Array.from({ length: 40 }, () => (
      Math.log(predictFuturePrices(volatile, 'sma', 'montecarlo', 60).at(-1).value)
    ));
    const median = Math.exp(medians.reduce((sum, value) => sum + value, 0) / medians.length);
    const expected = volatile.at(-1).close * Math.exp(60 * 0.001);
    expect(Math.abs(median / expected - 1)).toBeLessThan(0.01);
  });

  it('evaluates drift and AR, and reads retired and legacy names as one of them', () => {
    expect(FORECAST_MODEL_IDS).toEqual(['drift', 'ar']);
    expect(Object.fromEntries(['simple', 'holt', 'prophet', 'arima', 'drift', 'ar', 'montecarlo']
      .map((name) => [name, resolveForecastModel(name)]))).toEqual({
      simple: 'drift', holt: 'drift', prophet: 'drift', arima: 'ar', drift: 'drift', ar: 'ar', montecarlo: 'montecarlo',
    });
    expect(predictFuturePrices(points, 'sma', 'arima', 5)).toEqual(predictFuturePrices(points, 'sma', 'ar', 5));
    for (const name of ['simple', 'holt', 'prophet']) {
      expect(predictFuturePrices(points, 'sma', name, 5)).toEqual(predictFuturePrices(points, 'sma', 'drift', 5));
    }
  });

  it('returns [] on insufficient data or unknown model', () => {
    expect(predictFuturePrices(points.slice(0, 5), 'sma', 'drift', 10)).toEqual([]);
    expect(predictFuturePrices(points, 'sma', 'lstm', 10)).toEqual([]);
  });
});
