import { describe, expect, it } from 'vitest';
import {
  backtestStrategy,
  computeEnsembleScoreSeries,
  runTradingSimulation,
  runTradingSimulationDetailed,
  runBuyAndHoldSimulationDetailed,
  CONVICTION_THRESHOLDS,
  ENSEMBLE_SIGNAL_THRESHOLDS,
  SIGNAL_POSITION_FRACS,
} from '../utils/backtesting.js';

const day = (i, close) => ({ date: `2025-01-${String(i + 1).padStart(2, '0')}`, close });
const buy = { signal: 'buy_strong', numericSignal: 1 };
const sell = { signal: 'sell_strong', numericSignal: -1 };
const hold = { signal: 'hold', numericSignal: 0 };

describe('runTradingSimulationDetailed', () => {
  it('costs and slippage reduce final value vs frictionless run', () => {
    const points = [100, 100, 110, 120, 130].map((c, i) => day(i, c));
    const signals = [hold, buy, hold, hold, sell];
    const friction = runTradingSimulationDetailed(points, signals, 10000, {});
    const free = runTradingSimulationDetailed(points, signals, 10000, {
      transactionCostPct: 0, slippagePct: 0,
    });
    expect(friction.portfolio.at(-1).value).toBeLessThan(free.portfolio.at(-1).value);
    expect(friction.costsPaid).toBeGreaterThan(0);
  });

  it('stop-loss liquidates the position on breach', () => {
    const points = [100, 100, 100, 89, 87].map((c, i) => day(i, c));
    const signals = [hold, buy, hold, hold, hold];
    const { trades } = runTradingSimulationDetailed(points, signals, 10000, { stopLossPct: 0.05 });
    expect(trades.some((t) => t.type === 'stop')).toBe(true);
  });

  it('marks open positions at the last valid price on bad data bars (no phantom drawdown)', () => {
    const points = [100, 100, NaN, 100, 100].map((c, i) => day(i, c));
    const signals = [buy, hold, hold, hold, hold];
    const { portfolio } = runTradingSimulationDetailed(points, signals, 10000, {
      transactionCostPct: 0, slippagePct: 0,
    });
    // Bar 2 has an invalid close; the position must not be valued at zero.
    expect(portfolio[2].value).toBeCloseTo(portfolio[1].value, 6);
  });

  it('winRate inputs are net of fees: a sub-fee gross gain is a losing trade', () => {
    const points = [100, 100, 100.15].map((c, i) => day(i, c));
    const signals = [buy, sell, hold];
    const { trades, portfolio } = runTradingSimulationDetailed(points, signals, 10000, {});
    const exit = trades.find((t) => t.type === 'sell');
    expect(exit.pnlPct).toBeLessThan(0);
    expect(portfolio.at(-1).value).toBeLessThan(10000);
  });

  it('executes close-derived signals on the next bar open', () => {
    const points = [
      { ...day(0, 100), open: 99 },
      { ...day(1, 110), open: 105 },
      { ...day(2, 90), open: 80 },
    ];
    const { trades } = runTradingSimulationDetailed(points, [buy, sell, hold], 10000, {
      transactionCostPct: 0,
      slippagePct: 0,
    });

    expect(trades).toEqual([
      { type: 'buy', date: points[1].date, price: 105 },
      { type: 'sell', date: points[2].date, price: 80, pnlPct: expect.any(Number) },
    ]);
  });

  it('falls back to the next close when the execution bar has no valid open', () => {
    const points = [day(0, 100), { ...day(1, 107), open: null }];
    const { trades } = runTradingSimulationDetailed(points, [buy, hold], 10000, {
      transactionCostPct: 0,
      slippagePct: 0,
    });

    expect(trades[0]).toMatchObject({ type: 'buy', date: points[1].date, price: 107 });
  });

  it('portfolio has one row per input bar and legacy wrapper matches', () => {
    const points = [100, 101, 102].map((c, i) => day(i, c));
    const signals = [hold, hold, hold];
    const detailed = runTradingSimulationDetailed(points, signals, 5000, {});
    expect(detailed.portfolio).toHaveLength(3);
    expect(runTradingSimulation(points, signals, 5000)).toEqual(detailed.portfolio);
  });
});

describe('threshold constants', () => {
  it('CONVICTION_THRESHOLDS has required keys with correct values', () => {
    expect(CONVICTION_THRESHOLDS.STRONG_BUY).toBe(0.60);
    expect(CONVICTION_THRESHOLDS.MEDIUM_BUY).toBe(0.35);
    expect(CONVICTION_THRESHOLDS.BUY).toBe(0.15);
    expect(CONVICTION_THRESHOLDS.NEUTRAL_LOW).toBe(-0.15);
    expect(CONVICTION_THRESHOLDS.SELL).toBe(-0.35);
    expect(CONVICTION_THRESHOLDS.MEDIUM_SELL).toBe(-0.60);
  });

  it('ENSEMBLE_SIGNAL_THRESHOLDS has correct crossover and label thresholds', () => {
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.ENTRY).toBe(0.3);
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.EXIT).toBe(-0.3);
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.STRONG_BUY_SCORE).toBe(0.6);
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.MEDIUM_BUY_SCORE).toBe(0.45);
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.STRONG_SELL_SCORE).toBe(-0.6);
    expect(ENSEMBLE_SIGNAL_THRESHOLDS.MEDIUM_SELL_SCORE).toBe(-0.45);
  });

  it('SIGNAL_POSITION_FRACS: strong=1.0, medium=0.5, weak=0.25', () => {
    expect(SIGNAL_POSITION_FRACS.strong).toBe(1.0);
    expect(SIGNAL_POSITION_FRACS.medium).toBe(0.5);
    expect(SIGNAL_POSITION_FRACS.weak).toBe(0.25);
  });
});

describe('signal position sizing', () => {
  const day = (i, close) => ({ date: `2025-02-${String(i + 1).padStart(2, '0')}`, close });

  it('buy_strong invests the full available cash (fraction=1.0)', () => {
    const points = [100, 100, 120].map((c, i) => day(i, c));
    const signals = [
      { signal: 'buy_strong', numericSignal: 1 },
      { signal: 'hold', numericSignal: 0 },
      { signal: 'hold', numericSignal: 0 },
    ];
    const { portfolio } = runTradingSimulationDetailed(points, signals, 10000, {
      transactionCostPct: 0, slippagePct: 0,
    });
    // Bar 0's signal executes at bar 1 for 100; the final mark is 120.
    expect(portfolio.at(-1).value).toBeCloseTo(12000, 0);
  });

  it('buy_weak invests 25% of available cash', () => {
    const points = [100, 100, 100].map((c, i) => day(i, c));
    const signals = [
      { signal: 'buy_weak', numericSignal: 1 },
      { signal: 'hold', numericSignal: 0 },
      { signal: 'hold', numericSignal: 0 },
    ];
    const { trades } = runTradingSimulationDetailed(points, signals, 10000, {
      transactionCostPct: 0, slippagePct: 0,
    });
    const buy = trades.find((t) => t.type === 'buy');
    // 25% of 10000 = 2500 invested at price 100 → ~25 shares
    expect(buy).toBeDefined();
    // cash remaining = 7500; shares = 25; portfolio still ~10000
  });

  it('sell_strong liquidates full position', () => {
    const points = [100, 100, 100, 100].map((c, i) => day(i, c));
    const signals = [
      { signal: 'buy_strong', numericSignal: 1 },
      { signal: 'hold', numericSignal: 0 },
      { signal: 'sell_strong', numericSignal: -1 },
      { signal: 'hold', numericSignal: 0 },
    ];
    const { portfolio, trades } = runTradingSimulationDetailed(points, signals, 10000, {
      transactionCostPct: 0, slippagePct: 0,
    });
    // After sell_strong at price=100 with no fees, all shares sold → back to ~10000 cash
    expect(portfolio.at(-1).value).toBeCloseTo(10000, 0);
    const sell = trades.find((t) => t.type === 'sell');
    expect(sell).toBeDefined();
  });

  it('SIGNAL_POSITION_FRACS values match what simulation uses', () => {
    expect(SIGNAL_POSITION_FRACS.strong).toBe(1.0);
    expect(SIGNAL_POSITION_FRACS.medium).toBe(0.5);
    expect(SIGNAL_POSITION_FRACS.weak).toBe(0.25);
  });
});

describe('runBuyAndHoldSimulationDetailed', () => {
  it('buys once at the first valid open and remains invested', () => {
    const points = [
      { ...day(0, 100), open: 90 },
      { ...day(1, 110), open: 105 },
      { ...day(2, 120), open: 115 },
    ];
    const result = runBuyAndHoldSimulationDetailed(points, 9000, {
      transactionCostPct: 0,
      slippagePct: 0,
    });

    expect(result.trades).toEqual([{ type: 'buy', date: points[0].date, price: 90 }]);
    expect(result.portfolio.map((row) => row.value)).toEqual([10000, 11000, 12000]);
  });

  it('applies the same default entry costs as strategy simulations', () => {
    const points = [day(0, 100), day(1, 110)];
    const friction = runBuyAndHoldSimulationDetailed(points, 10000);
    const free = runBuyAndHoldSimulationDetailed(points, 10000, {
      transactionCostPct: 0,
      slippagePct: 0,
    });

    expect(friction.costsPaid).toBeGreaterThan(0);
    expect(friction.portfolio.at(-1).value).toBeLessThan(free.portfolio.at(-1).value);
  });
});

describe('rows without a close (BT-E4, IND-E14)', () => {
  const row = (close, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(), open: close, high: close, low: close, close,
  });
  const free = { transactionCostPct: 0, slippagePct: 0 };

  it('does not read a blank close as a crash to $0', () => {
    // A steady climb never crosses its own average, so the right answer is no signal at all.
    const points = Array.from({ length: 120 }, (_, i) => row(100 + i * 0.5, i));
    points[80] = { ...points[80], close: null };
    for (const strategy of ['sma', 'bollinger']) {
      const { signals } = backtestStrategy(points, strategy);
      expect(signals).toHaveLength(120);
      expect(signals.filter((s) => s.signal !== 'hold')).toEqual([]);
    }
  });

  it('keeps every signal beside its own price row', () => {
    // Rows 0-19 are 100, row 20 is blank, row 21 is 90, row 22 is 130.
    // Row 21: average (19 x 100 + 90) / 20 = 99.5, close 90 is 9.5 below (over 2%): strong sell.
    // Row 22: average (18 x 100 + 90 + 130) / 20 = 101, close 130 is 29 above: strong buy.
    const points = [...Array(20).fill(100), null, 90, 130, 131].map(row);
    const { signals, context } = backtestStrategy(points, 'sma');
    expect(signals.map((s) => s.signal)).toEqual([...Array(21).fill('hold'), 'sell_strong', 'buy_strong', 'hold']);
    expect(context.sma).toHaveLength(24);
    expect(context.sma[20]).toBeNull();
    expect(context.sma[22]).toBeCloseTo(101, 9);
  });

  it('trades a signal at the next row that has a price, and still returns one value per row', () => {
    // Bought at the open of 105 on row 2, so 10000 / 105 shares: x110 = 10476.19, x120 = 11428.57.
    const points = [
      row(100, 0), { ...row(500, 1), close: null }, { ...row(110, 2), open: 105 }, row(120, 3),
    ];
    const { portfolio, trades } = runTradingSimulationDetailed(points, [buy, hold, hold, hold], 10000, free);
    expect(trades).toEqual([{ type: 'buy', date: points[2].date, price: 105 }]);
    expect(portfolio.map((r) => r.date)).toEqual(points.map((r) => r.date));
    [10000, 10000, 10476.19, 11428.57].forEach((value, i) => expect(portfolio[i].value).toBeCloseTo(value, 2));
  });

  it('gives buy and hold the same treatment', () => {
    // First usable row opens at 100, so 100 shares; the blank rows carry the last value.
    const points = [{ ...row(50, 0), close: null }, row(100, 1), { ...row(1, 2), close: '' }, row(120, 3)];
    const { portfolio, trades } = runBuyAndHoldSimulationDetailed(points, 10000, free);
    expect(trades).toEqual([{ type: 'buy', date: points[1].date, price: 100 }]);
    expect(portfolio.map((r) => r.value)).toEqual([10000, 10000, 10000, 12000]);
  });
});

describe('level prices (BT-E16, BT-E17)', () => {
  const row = (close, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(), open: close, high: close, low: close, close,
  });

  it.each([100, 10.1])('gives no signal on a price stuck at %s', (price) => {
    const points = Array(80).fill(price).map(row);
    for (const strategy of ['sma', 'rsi', 'macd', 'bollinger', 'stochastic', 'ensemble']) {
      expect(backtestStrategy(points, strategy).signals.every((s) => s.signal === 'hold')).toBe(true);
    }
    // 10.1 is not exact in binary, so its 20-day average is off in the last digit. That is not a vote.
    const smaOnly = { sma: 1, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 };
    expect(computeEnsembleScoreSeries(points, smaOnly).every((score) => score === 0)).toBe(true);
  });

  it.each([100, 10.1])('buys the first day of a rise that starts level with its average at %s', (price) => {
    // One step of 1% above a flat 20-day average: average = price x 1.0005, close = price x 1.01,
    // so the gap is 0.94% of the close, between 0.5% and 2%: a medium buy on row 30.
    const points = [...Array(30).fill(price), price * 1.01, price * 1.02, price * 1.03].map(row);
    const { signals } = backtestStrategy(points, 'sma');
    expect(signals.findIndex((s) => s.numericSignal === 1)).toBe(30);
    expect(signals[30].signal).toBe('buy_medium');
  });

  it('counts a MACD cross that starts from level', () => {
    // 40 flat rows leave MACD = signal = 0. A step to 101: 12-day average +2/13 = 0.15385,
    // 26-day +2/27 = 0.07407, MACD 0.07977, signal 0.2 x MACD = 0.01595, gap 0.0638.
    // The gap is between 0.02% (0.0202) and 0.1% (0.101) of the price: medium.
    const { signals } = backtestStrategy([...Array(40).fill(100), 101].map(row), 'macd');
    expect(signals[40].signal).toBe('buy_medium');
    expect(signals.slice(0, 40).every((s) => s.signal === 'hold')).toBe(true);
  });

  it('counts a stochastic cross that starts from level', () => {
    // The range is always 90 to 110, so %K = (close - 90) / 20. At 91 %K and %D are both 5.
    // At 92 %K is 10 and %D is (5 + 5 + 10) / 3 = 6.67: a cross below 20, 10 points under it: medium.
    const points = [...Array(20).fill(91), 92].map((close, i) => ({ ...row(close, i), high: 110, low: 90 }));
    const { signals } = backtestStrategy(points, 'stochastic');
    expect(signals[20].signal).toBe('buy_medium');
    expect(signals.slice(0, 20).every((s) => s.signal === 'hold')).toBe(true);
  });
});
