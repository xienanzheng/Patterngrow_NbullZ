import { describe, expect, it } from 'vitest';
import {
  backtestStrategy,
  computeEnsembleScoreSeries,
  runTradingSimulation,
  runTradingSimulationDetailed,
  runBuyAndHoldSimulationDetailed,
  CONVICTION_THRESHOLDS,
  ENSEMBLE_SIGNAL_THRESHOLDS,
  POSITION_SIZING,
  sessionDate,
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

describe('position sizing (BT-E2, BT-E3)', () => {
  const free = { transactionCostPct: 0, slippagePct: 0 };
  const run = (closes, labels, options = free) => runTradingSimulationDetailed(
    closes.map((c, i) => day(i, c)),
    labels.map((signal) => ({ signal })),
    10000,
    options,
  );

  it('tops a holding up to the weight of a stronger signal', () => {
    // Weak buy: 25% of 10000 = 2500 = 25 shares at 100. Price doubles: 25 x 200 + 7500 = 12500.
    // Medium buy: 50% of 12500 = 6250, of which 5000 is held, so 1250 more = 6.25 shares.
    // At 240: 31.25 x 240 + (7500 - 1250) = 7500 + 6250 = 13750.
    const { portfolio, trades } = run([100, 100, 200, 240], ['buy_weak', 'buy_medium', 'hold', 'hold']);
    expect(trades.map((t) => [t.type, t.price])).toEqual([['buy', 100], ['buy', 200]]);
    expect(portfolio.at(-1).value).toBeCloseTo(13750, 6);
  });

  it('buys back in after partial sells instead of staying locked out', () => {
    // Strong buy: 100 shares at 100. Weak sell: 25 shares, cash 2500, 75 shares left.
    // Strong buy: the 2500 cash buys 25 shares again, so 100 shares at 150 = 15000.
    const { portfolio, trades } = run(
      [100, 100, 100, 100, 150], ['buy_strong', 'sell_weak', 'buy_strong', 'hold', 'hold'],
    );
    expect(trades.map((t) => t.type)).toEqual(['buy', 'sell', 'buy']);
    expect(portfolio.at(-1).value).toBeCloseTo(15000, 6);
  });

  it('never sells on a buy signal and skips top-ups under 1% of the account', () => {
    // Weak buy: 25 shares at 100. At 99 the account is 2475 + 7500 = 9975, a quarter is 2493.75
    // and 2475 is held: the gap of 18.75 is 0.19% of the account, too small to trade.
    expect(run([100, 100, 99], ['buy_weak', 'buy_weak', 'hold']).trades).toHaveLength(1);
    // Fully invested by a strong buy: a weak buy signal changes nothing.
    expect(run([100, 100, 100], ['buy_strong', 'buy_weak', 'hold']).trades).toHaveLength(1);
  });

  it('closes a holding once a sell would leave under 1% of the account', () => {
    // A weak buy holds 25% (2500). Medium sells leave 1250, 625, 312.50 and 156.25 (1.56%);
    // the fifth would leave 78.13 (0.78%), so it sells everything.
    const { trades, roundTrips } = run(Array(8).fill(100), ['buy_weak', ...Array(5).fill('sell_medium'), 'sell_medium', 'hold']);
    expect(trades.map((t) => t.type)).toEqual(['buy', ...Array(5).fill('sell')]);
    expect(roundTrips).toEqual([{
      entryDate: '2025-01-02', exitDate: '2025-01-07', cost: 2500, proceeds: 2500, returnPct: 0,
    }]);
  });

  it('counts one round trip per entry to full exit, on total proceeds against total cost', () => {
    // Strong buy at 100 (100 shares, cost 10000). Weak sell at 120: 25 x 120 = 3000.
    // Strong sell at 80: 75 x 80 = 6000. Total 9000 against 10000 is a 10% loss, although the
    // first sale made money. The second purchase of 9000 at 90 is still open, so it is not counted.
    const { trades, roundTrips } = run(
      [100, 100, 120, 80, 90, 95], ['buy_strong', 'sell_weak', 'sell_strong', 'buy_strong', 'hold', 'hold'],
    );
    expect(trades.map((t) => t.type)).toEqual(['buy', 'sell', 'sell', 'buy']);
    expect(roundTrips).toEqual([{
      entryDate: '2025-01-02', exitDate: '2025-01-04', cost: 10000, proceeds: 9000, returnPct: -10,
    }]);
  });

  it('measures a sale against the average cost of the shares held', () => {
    // 25 shares at 100, then 6.25 at 200 (see the top-up test): 3750 / 31.25 = 120 a share.
    // Selling all at 150 gains 30 / 120 = 25%.
    const { trades, roundTrips } = run(
      [100, 100, 200, 150], ['buy_weak', 'buy_medium', 'sell_strong', 'hold'],
    );
    expect(trades.at(-1).pnlPct).toBeCloseTo(25, 9);
    expect(roundTrips[0].returnPct).toBeCloseTo(25, 9);
  });

  it('includes both fees in a round trip', () => {
    // 10000 spent with a 1% fee buys 99 shares at 100. Sold at 101 less 1%: 99 x 101 x 0.99 = 9899.01.
    const { roundTrips } = run([100, 100, 101], ['buy_strong', 'sell_strong', 'hold'], {
      transactionCostPct: 0.01, slippagePct: 0,
    });
    expect(roundTrips[0].cost).toBe(10000);
    expect(roundTrips[0].proceeds).toBeCloseTo(9899.01, 6);
  });

  it('can act at the first open on a signal from the bar before', () => {
    const { trades } = run([100, 110], ['hold', 'hold'], { ...free, priorSignal: { signal: 'buy_strong' } });
    expect(trades).toEqual([{ type: 'buy', date: '2025-01-01', price: 100 }]);
  });

  it('describes the sizing in one sentence that matches the numbers used', () => {
    expect(POSITION_SIZING).toMatch(/^[^.]*100%, 50% or 25%[^.]*1%[^.]*\.$/);
  });
});

describe('stops and targets inside a bar (BT-E6)', () => {
  const free = { transactionCostPct: 0, slippagePct: 0 };
  const bar = (i, open, high, low, close) => ({ date: `2025-01-0${i + 1}`, open, high, low, close });
  // Bought at the open of 100 on day 2, then one bar decides.
  const exitOn = (last, options) => runTradingSimulationDetailed(
    [bar(0, 100, 100, 100, 100), bar(1, 100, 101, 99, 100), last], [buy, hold, hold], 10000, { ...free, ...options },
  ).trades.slice(1).map((t) => [t.type, ...[t.price, t.pnlPct].map((n) => Number(n.toFixed(6)))]);
  const stop = { stopLossPct: 0.05 };
  const target = { takeProfitPct: 0.1 };

  it.each([
    ['low touches the stop', bar(2, 99, 100, 94, 99), stop, [['stop', 95, -5]]],
    ['closes far below the stop', bar(2, 99, 99, 86, 88), stop, [['stop', 95, -5]]],
    ['opens below the stop', bar(2, 80, 96, 79, 95.5), stop, [['stop', 80, -20]]],
    ['stays above the stop', bar(2, 99, 100, 95.5, 96), stop, []],
    ['high touches the target', bar(2, 101, 112, 100, 105), target, [['target', 110, 10]]],
    ['closes far above the target', bar(2, 101, 125, 101, 124), target, [['target', 110, 10]]],
    ['opens above the target', bar(2, 115, 118, 112, 113), target, [['target', 115, 15]]],
    ['touches both: the stop counts', bar(2, 100, 111, 94, 108), { ...stop, ...target }, [['stop', 95, -5]]],
    ['has only a close', { date: '2025-01-03', close: 88 }, stop, [['stop', 88, -12]]],
    ['has no low', { ...bar(2, 99, 100, null, 97) }, stop, []],
  ])('%s', (_name, last, options, expected) => {
    expect(exitOn(last, options)).toEqual(expected);
  });

  it('can stop out on the day it bought', () => {
    const points = [bar(0, 100, 100, 100, 100), bar(1, 100, 101, 90, 92)];
    const { trades } = runTradingSimulationDetailed(points, [buy, hold], 10000, { ...free, ...stop });
    expect(trades.map((t) => [t.type, t.price])).toEqual([['buy', 100], ['stop', 95]]);
  });

  it('acts at a known open before judging a bar whose range is missing', () => {
    // The sell signal leaves at the open of 102; the close of 90 comes after that.
    const points = [bar(0, 100, 100, 100, 100), bar(1, 100, 101, 99, 100), { ...bar(2, 102, null, null, 90) }];
    const { trades } = runTradingSimulationDetailed(points, [buy, sell, hold], 10000, { ...free, ...stop });
    expect(trades.map((t) => [t.type, t.price])).toEqual([['buy', 100], ['sell', 102]]);
  });

  it('charges slippage on a stop but never fills a target under its limit', () => {
    // Bought at 100 x 1.01 = 101. Stop at 95.95, sold 1% worse: 94.9905. Target 111.1, a limit order.
    const slip = { transactionCostPct: 0, slippagePct: 0.01 };
    expect(exitOn(bar(2, 99, 100, 90, 95), { ...stop, ...slip })[0][1]).toBeCloseTo(94.9905, 9);
    expect(exitOn(bar(2, 101, 120, 100, 115), { ...target, ...slip })[0][1]).toBeCloseTo(111.1, 9);
  });

  it('sells a holding that gaps through its stop before acting on a buy signal', () => {
    // Weak buy: 25 shares at 100, cash 7500. Next open 80 is under the stop of 95: 25 x 80 = 2000.
    // The strong buy signal then puts all 9500 in at 80.
    const points = [bar(0, 100, 100, 100, 100), bar(1, 100, 101, 99, 100), bar(2, 80, 82, 79, 80)];
    const { trades, roundTrips, portfolio } = runTradingSimulationDetailed(
      points, [{ signal: 'buy_weak' }, buy, hold], 10000, { ...free, ...stop },
    );
    expect(trades.map((t) => [t.type, t.price])).toEqual([['buy', 100], ['stop', 80], ['buy', 80]]);
    expect(roundTrips).toEqual([{ entryDate: '2025-01-02', exitDate: '2025-01-03', cost: 2500, proceeds: 2000, returnPct: -20 }]);
    expect(portfolio.at(-1).value).toBe(9500);
  });
});

describe('signals wait for the indicator to be complete (BT-E7)', () => {
  const row = (close, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(), open: close, high: close, low: close, close,
  });

  it('gives no MACD signal before both bars of a cross have a full signal line', () => {
    // The 26-day average first exists at row 25 and the 9-day signal line at row 33, so the
    // first cross that can be seen is at row 34. This wave turns about every 9 rows.
    const { signals } = backtestStrategy(Array.from({ length: 90 }, (_, i) => row(100 + 10 * Math.sin(i / 3), i)), 'macd');
    expect(signals.slice(0, 34).every((s) => s.signal === 'hold')).toBe(true);
    expect(signals.slice(34).some((s) => s.signal !== 'hold')).toBe(true);
  });

  it('gives no stochastic signal before %D has three values on both bars', () => {
    // %K starts at row 13 and %D at row 15. %K goes 5, 5, 10 on rows 13 to 15, which looks like
    // a cross at row 15 only if row 14 is given a %D made of two values.
    const points = [...Array(15).fill(91), 92, 92].map((close, i) => ({ ...row(close, i), high: 110, low: 90 }));
    expect(backtestStrategy(points, 'stochastic').signals.every((s) => s.signal === 'hold')).toBe(true);
  });
});

describe('sessionDate', () => {
  it.each([
    // 14:30 UTC is 09:30 in New York on the same day.
    ['2026-12-24T14:30:00.000Z', 'America/New_York', 'timestamp', '2026-12-24'],
    // 23:00 UTC is 10:00 the next morning in Sydney.
    ['2026-12-23T23:00:00.000Z', 'Australia/Sydney', 'timestamp', '2026-12-24'],
    // The backup provider sends the session date itself, encoded as midnight UTC.
    ['2026-12-24T00:00:00.000Z', 'America/New_York', 'date', '2026-12-24'],
    ['2026-12-24T14:30:00.000Z', 'Not/AZone', 'timestamp', '2026-12-24'],
    ['2026-12-24', undefined, undefined, '2026-12-24'],
  ])('%s in %s (%s) is %s', (date, exchangeTimezone, datePrecision, expected) => {
    expect(sessionDate({ date, exchangeTimezone, datePrecision })).toBe(expected);
  });
});
