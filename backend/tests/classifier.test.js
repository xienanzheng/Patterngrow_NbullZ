import { describe, expect, it } from 'vitest';
import { buildDataset, directionalForecast, predictProba, trainLogistic } from '../utils/classifier.js';

// Momentum regime series: 20 bars up 1%, then 20 bars down 1%, repeated.
// ret1/ret5 are strongly informative for the 5-day-ahead label.
const mkMomentumHistory = (n) => {
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const up = Math.floor(i / 20) % 2 === 0;
    price *= up ? 1.01 : 0.99;
    return {
      date: new Date(Date.UTC(2023, 0, 1 + i)).toISOString(),
      close: price,
      high: price * 1.005,
      low: price * 0.995,
      open: price,
      volume: 1_000_000 + (i % 7) * 10_000,
    };
  });
};

describe('buildDataset', () => {
  it('drops rows whose label-bar close is invalid instead of mislabeling them 0', () => {
    const history = mkMomentumHistory(300);
    const clean = buildDataset(history, 5);
    history[100] = { ...history[100], close: NaN };
    const gappy = buildDataset(history, 5);
    expect(gappy.X.length).toBeLessThan(clean.X.length);
    gappy.y.forEach((label) => expect([0, 1]).toContain(label));
  });

  it.each([null, 0])('never reads a missing price (%s) as a fall', (missing) => {
    // The price rises 1% every day, so every day that has a price 5 days later has a rise.
    const rising = mkMomentumHistory(120).map((row, i) => ({ ...row, close: 100 * 1.01 ** i }));
    const clean = buildDataset(rising, 5);
    // Days 33 to 114 have one: the MACD signal line starts on the 34th bar and the last 5 have no future yet.
    expect(clean.y).toEqual(Array(82).fill(1));
    rising[100] = { ...rising[100], close: missing };
    const { y } = buildDataset(rising, 5);
    expect(y.every((label) => label === 1)).toBe(true);
    // Lost: day 95, whose future it is, and day 100 with every later day that looks back on it.
    expect(y.length).toBeLessThan(82);
  });

  it('builds finite feature rows with binary labels', () => {
    const { X, y } = buildDataset(mkMomentumHistory(300), 5);
    expect(X.length).toBeGreaterThan(200);
    expect(X.length).toBe(y.length);
    X.forEach((row) => {
      expect(row).toHaveLength(6);
      row.forEach((v) => expect(Number.isFinite(v)).toBe(true));
    });
    y.forEach((label) => expect([0, 1]).toContain(label));
  });
});

describe('trainLogistic + predictProba', () => {
  it('learns a separable pattern', () => {
    const X = Array.from({ length: 200 }, (_, i) => [i < 100 ? -1 : 1, 0, 0, 0, 0, 0]);
    const y = Array.from({ length: 200 }, (_, i) => (i < 100 ? 0 : 1));
    const model = trainLogistic(X, y);
    expect(predictProba(model, [1, 0, 0, 0, 0, 0])).toBeGreaterThan(0.7);
    expect(predictProba(model, [-1, 0, 0, 0, 0, 0])).toBeLessThan(0.3);
  });
});

describe('directionalForecast', () => {
  it('beats coin-flip on a strong momentum series and reports accuracy', () => {
    const out = directionalForecast(mkMomentumHistory(400), { horizon: 5 });
    expect(out).not.toBeNull();
    expect(out.probUp).toBeGreaterThanOrEqual(0);
    expect(out.probUp).toBeLessThanOrEqual(1);
    expect(out.accuracy).toBeGreaterThan(0.55);
  });

  describe('while the latest session is still trading', () => {
    const session = { exchangeTimezone: 'America/New_York', datePrecision: 'timestamp' };
    // 300 weekday bars, the last on Wednesday 23 December 2026. New York is five hours behind UTC.
    const days = [];
    for (let time = Date.parse('2026-12-23T14:30:00Z'); days.length < 300; time -= 86_400_000) {
      if (![0, 6].includes(new Date(time).getUTCDay())) days.unshift(new Date(time).toISOString());
    }
    const bars = mkMomentumHistory(300).map((row, i) => ({ ...row, ...session, date: days[i] }));
    const at = (time, rows) => directionalForecast(rows, { horizon: 5, now: new Date(time) });

    it('predicts from the last finished one', () => {
      // At 11:00 the bar has a twentieth of a day's volume.
      const trading = [...bars.slice(0, -1), { ...bars.at(-1), volume: 50_000 }];
      const morning = at('2026-12-23T16:00:00Z', trading);
      expect(morning).toEqual(at('2026-12-24T03:00:00Z', bars.slice(0, -1)));
      expect(morning.testSamples).toBeGreaterThan(0);
    });

    it('uses it once it has closed', () => {
      const evening = at('2026-12-23T21:30:00Z', bars);
      expect(evening.probUp).not.toBe(at('2026-12-23T16:00:00Z', bars).probUp);
      expect(evening).toEqual(at('2026-12-28T15:00:00Z', bars));
    });
  });

  it('returns the share of rises on the days it was tested on', () => {
    // The price rises 1% a day up to day 274 and then falls 1% a day. Of the 300 bars, days 33 to 294 are usable:
    // the MACD signal line starts on the 34th and the last 5 have no future yet. That is 262, and those after the
    // first floor(0.75 x 262) = 196 are tested: day 229 on, 66 days. Five days later the price is higher up to
    // day 271 (3 rises and 2 falls, 1.01^3 x 0.99^2 = 1.0098) and lower from day 272 (1.01^2 x 0.99^3 = 0.9898).
    // So 229 to 271 are the rises, 43.
    const rows = mkMomentumHistory(300).map((row, i) => ({
      ...row, exchangeTimezone: 'America/New_York', close: 100 * 1.01 ** Math.min(i, 274) * 0.99 ** Math.max(0, i - 274),
    }));
    const { testSamples, baselineUpShare } = directionalForecast(rows, { horizon: 5 });
    expect(testSamples).toBe(66);
    expect(baselineUpShare).toBeCloseTo(43 / 66, 12);
  });

  it('returns null on insufficient history', () => {
    expect(directionalForecast(mkMomentumHistory(50), { horizon: 5 })).toBeNull();
  });
});
