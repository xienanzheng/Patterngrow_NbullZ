import { describe, expect, it } from 'vitest';
import {
  evaluateForecastModel,
  evaluateNaiveBaseline,
  evaluateStrategy,
  forecastMetrics,
  maxDrawdownPct,
  walkForwardSplits,
} from '../utils/evaluation.js';
import { POSITION_SIZING } from '../utils/backtesting.js';

const mkHistory = (n, fn) => Array.from({ length: n }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(),
  close: fn(i),
  high: fn(i) * 1.01,
  low: fn(i) * 0.99,
  open: fn(i),
  volume: 1_000_000,
}));

describe('walkForwardSplits', () => {
  it('produces chronological non-overlapping test windows with no lookahead', () => {
    const history = mkHistory(120, (i) => 100 + i);
    const splits = walkForwardSplits(history, { folds: 3, horizon: 10, minTrain: 60 });
    expect(splits).toHaveLength(3);
    splits.forEach(({ train, test }) => {
      expect(test).toHaveLength(10);
      // no lookahead: last train row is strictly before first test row
      expect(new Date(train.at(-1).date) < new Date(test[0].date)).toBe(true);
    });
    // non-overlap: consecutive test windows are adjacent
    expect(splits[0].test.at(-1).date < splits[1].test[0].date).toBe(true);
  });

  it('throws when history is too short', () => {
    expect(() => walkForwardSplits(mkHistory(30, (i) => i), { folds: 4, horizon: 10 })).toThrow();
  });
});

describe('forecastMetrics', () => {
  it('computes mae/rmse/directional accuracy', () => {
    const m = forecastMetrics([11, 12], [10, 14], 10);
    expect(m.mae).toBeCloseTo(1.5, 6);
    expect(m.rmse).toBeCloseTo(Math.sqrt((1 + 4) / 2), 6);
    // day1 actual == origin (no direction, skipped); day2 both up → 1/1
    expect(m.directionalAccuracy).toBe(1);
  });

  it('counts the size of the miss, but no direction, for a forecast equal to the last price', () => {
    // Misses of 2 and 1. Only the second day has a direction call, up, and the price rose.
    expect(forecastMetrics([10, 12], [12, 11], 10)).toMatchObject({ mae: 1.5, directionalAccuracy: 1 });
    expect(forecastMetrics([10, 10], [12, 11], 10)).toMatchObject({ mae: 1.5, directionalAccuracy: null });
  });
});

describe('evaluateForecastModel', () => {
  it('drift beats flat baseline on a pure exponential trend', () => {
    const history = mkHistory(200, (i) => 100 * Math.exp(0.002 * i));
    const drift = evaluateForecastModel(history, 'drift', { folds: 3, horizon: 10 });
    const naive = evaluateNaiveBaseline(history, { folds: 3, horizon: 10 });
    expect(drift.mae).toBeLessThan(naive.mae);
    expect(drift.directionalAccuracy).toBe(1);
  });

  it('gives the last price kept the same miss as no change in price, and no direction', () => {
    const history = mkHistory(200, (i) => 100 + Math.sin(i / 6) * 12);
    const { model, directionalAccuracy, ...misses } = evaluateForecastModel(history, 'steady');
    const naive = evaluateNaiveBaseline(history);
    expect(model).toBe('steady');
    expect(directionalAccuracy).toBeNull();
    expect(misses).toEqual({ folds: 4, horizon: 10, mae: naive.mae, rmse: naive.rmse, mape: naive.mape });
  });

  it('forecasts from one year of prices, as the site does', () => {
    // Rising 1% a day for 250 days, then level for 350. The last year before each fold is level.
    const history = mkHistory(600, (i) => 100 * 1.01 ** Math.min(i, 250));
    expect(evaluateForecastModel(history, 'drift').mae).toBe(0);
  });

  it('asks for enough history that every model is tested on the same days', () => {
    // 126 days for the first forecast and 4 folds of 10.
    const history = mkHistory(170, (i) => 100 + Math.sin(i / 6) * 12);
    for (const model of ['steady', 'drift', 'ar']) expect(evaluateForecastModel(history, model).folds).toBe(4);
    expect(() => evaluateForecastModel(history.slice(5), 'drift')).toThrow('Need at least 166 bars for 4 folds of horizon 10; got 165.');
    expect(() => evaluateNaiveBaseline(history.slice(5))).toThrow('Need at least 166 bars');
  });
});

describe('evaluateStrategy', () => {
  it('reports strategy vs buy-and-hold on the held-out window', () => {
    const history = mkHistory(200, (i) => 100 + Math.sin(i / 6) * 12);
    const out = evaluateStrategy(history, 'rsi', {});
    expect(out.testBars).toBeGreaterThan(40);
    expect(typeof out.strategyReturn).toBe('number');
    expect(typeof out.buyHoldReturn).toBe('number');
    expect(out.maxDrawdown).toBeLessThanOrEqual(0);
  });
});

describe('maxDrawdownPct', () => {
  it('finds the deepest peak-to-trough drop', () => {
    const dd = maxDrawdownPct([{ value: 100 }, { value: 150 }, { value: 75 }, { value: 120 }]);
    expect(dd).toBeCloseTo(-50, 6);
  });
});

describe('rows without a close (BT-E9, FC-P12)', () => {
  const history = mkHistory(180, (i) => 100 + Math.sin(i / 6) * 12);
  const blank = (at) => [...history.slice(0, at), { ...history[at], date: `${history[at].date}x`, close: null }, ...history.slice(at)];

  it.each([175, 100, 180])('gives the same evaluation with an empty row at %i', (at) => {
    const gappy = at === 180 ? [...history, { ...history[179], close: null }] : blank(at);
    for (const model of ['steady', 'drift', 'ar']) {
      expect(evaluateForecastModel(gappy, model)).toEqual(evaluateForecastModel(history, model));
    }
    expect(evaluateNaiveBaseline(gappy)).toEqual(evaluateNaiveBaseline(history));
    expect(evaluateStrategy(gappy, 'sma')).toEqual(evaluateStrategy(history, 'sma'));
  });
});

describe('evaluateStrategy measures both sides the same way (BT-E10, BT-E12, FC-P18, FC-P19)', () => {
  it('starts buy and hold at the first held-out open, with the same costs', () => {
    // 100 bars, 70% training, so the held-out part starts at bar 70: it opens at 110, closes at 88
    // and stays there. Buy and hold: 10000 x 0.999 / (110 x 1.0005) x 88 = 7988.00, a 20.12% loss.
    const history = mkHistory(100, (i) => (i < 70 ? 100 : 88)).map((row, i) => (i === 70 ? { ...row, open: 110, high: 110 } : row));
    const out = evaluateStrategy(history, 'sma');
    expect(out.buyHoldReturn).toBeCloseTo(-20.12, 2);
    expect(out).toMatchObject({ from: '2024-03-11', to: '2024-04-09', testBars: 30 });
  });

  it('counts a fall on the first held-out day in the drawdown', () => {
    // Flat at 100, then bar 69 closes at 103: average (19 x 100 + 103) / 20 = 100.15, 2.77% under the
    // close, a strong buy. Bar 70 opens at 110 and closes at 88, so the strategy buys at
    // 110 x 1.0005 with a 0.1% fee: 7988.00, and it never recovers. Later sales only add costs.
    const history = mkHistory(100, (i) => (i < 69 ? 100 : i === 69 ? 103 : 88))
      .map((row, i) => (i === 70 ? { ...row, open: 110, high: 110 } : row));
    const out = evaluateStrategy(history, 'sma');
    expect(out.strategyReturn).toBeLessThan(-20.1);
    expect(out.maxDrawdown).toBeCloseTo(out.strategyReturn, 9);
  });
});

describe('win rate (BT-E3)', () => {
  // 70 training bars at 100, then a held-out part whose crossings are known.
  const withTest = (closes) => mkHistory(70 + closes.length, (i) => (i < 70 ? 100 : closes[i - 70]));

  it('is empty when no trade has been completed', () => {
    // Climbing from the first held-out bar on: one purchase, never sold.
    const out = evaluateStrategy(withTest(Array.from({ length: 30 }, (_, i) => 103 + i)), 'sma');
    expect(out.completedTrades).toBe(0);
    expect(out.winRate).toBeNull();
    expect(out.trades).toBe(1);
  });

  it('counts a completed trade once', () => {
    // Bar 70 at 103 (average 100.15): strong buy, bought at the next open, 104.
    // The jump to 150 is held. The fall to 90 is far under the average: strong sell, sold at the
    // next open, 90: one completed trade, a loss. Staying at 90 gives no further cross.
    const out = evaluateStrategy(withTest([103, 104, ...Array(8).fill(150), ...Array(20).fill(90)]), 'sma');
    expect(out).toMatchObject({ completedTrades: 1, winRate: 0, trades: 2 });
  });

  it('states the sizing', () => {
    expect(evaluateStrategy(withTest(Array(30).fill(100)), 'sma').sizing).toBe(POSITION_SIZING);
  });
});

describe('maxDrawdownPct with a starting value', () => {
  it('measures the first value against it', () => {
    // 100 to 80 is -20%; the recovery to 90 does not deepen it.
    expect(maxDrawdownPct([{ value: 80 }, { value: 90 }], 100)).toBeCloseTo(-20, 9);
    expect(maxDrawdownPct([{ value: 80 }, { value: 90 }])).toBe(0);
  });
});
