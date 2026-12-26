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
  const points = Array.from({ length: 120 }, (_, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(),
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
    const fridayPoints = points.map((point) => ({ ...point }));
    fridayPoints.at(-1).date = '2025-05-02T00:00:00.000Z';
    const out = predictFuturePrices(fridayPoints, 'sma', 'drift', 3);

    expect(out.map((point) => point.date)).toEqual([
      '2025-05-05',
      '2025-05-06',
      '2025-05-07',
    ]);
    expect(out.every((point) => ![0, 6].includes(new Date(`${point.date}T00:00:00Z`).getUTCDay()))).toBe(true);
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
