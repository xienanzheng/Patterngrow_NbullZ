import { describe, expect, it } from 'vitest';
import { backtestView, evaluationProblem, evaluationView, readBacktest } from '../../frontend/src/utils/backtestText.js';

const form = { symbol: 'aapl', benchmark: 'SPY', period: '1y', strategy: 'sma', capital: '10000', stopLoss: '5', takeProfit: '' };

describe('the backtest form', () => {
  it('becomes a request with the ticker as the server writes it', () => {
    expect(readBacktest({ ...form, symbol: ' brk.b ' })).toEqual({
      run: { symbol: 'BRK-B', benchmark: 'SPY', period: '1y', strategy: 'sma', initialCapital: 10000, stopLossPct: 5, takeProfitPct: 0 },
    });
  });

  it('says what has to change before it can run', () => {
    expect(readBacktest({ ...form, symbol: '' }).problem).toBe('Enter a ticker.');
    expect(readBacktest({ ...form, capital: '0' }).problem).toMatch(/^Enter a starting amount/);
    expect(readBacktest({ ...form, stopLoss: '100' }).problem).toBe('Stop loss and take profit go from 0 to 99%.');
    expect(readBacktest({ ...form, takeProfit: '-1' }).problem).toBe('Stop loss and take profit go from 0 to 99%.');
  });
});

describe('a backtest result', () => {
  const answer = {
    symbol: 'AAPL', benchmarkSymbol: 'SPY', strategy: 'sma', period: '1y', from: '2025-12-24', to: '2026-12-24', sizing: 'Sizes.',
    target: {
      equity: [{ date: '2025-12-24', value: 10000 }, { date: '2025-12-26', value: 9900 }],
      trades: [
        { type: 'BUY', date: '2025-12-24', price: 100, changePct: null },
        { type: 'STOP', date: '2025-12-26', price: 95, changePct: -5.2 },
        { type: 'TARGET', date: '2025-12-26', price: 110, changePct: 9.8 },
      ],
      metrics: { finalValue: 9900, totalReturn: -1, maxDrawdown: -1 },
    },
    benchmark: { equity: [{ date: '2025-12-24', value: 10000 }], trades: [], metrics: { finalValue: 10100, totalReturn: 1, maxDrawdown: 0 } },
  };
  const run = { initialCapital: 10000, stopLossPct: 5, takeProfitPct: 0 };

  it('names the ticker, strategy and dates it belongs to, and the rules it ran with', () => {
    const view = backtestView(answer, run);
    expect(view.title).toBe('AAPL, 20-bar moving average, Dec 24, 2025 to Dec 24, 2026');
    expect(view.rules).toBe('Started with 10,000.00. Stop loss 5%, no take profit. Sizes.');
    expect(backtestView(answer, { ...run, stopLossPct: 0 }).rules).toContain('No stop loss, no take profit.');
  });

  it('puts both lines on the same dates and leaves a gap where one has no price', () => {
    expect(backtestView(answer, run).rows).toEqual([
      { date: '2025-12-24', strategy: 10000, benchmark: 10000 },
      { date: '2025-12-26', strategy: 9900, benchmark: null },
    ]);
  });

  it('lists the newest trades first, in words', () => {
    const { trades } = backtestView(answer, run);
    expect(trades.map((trade) => trade.what)).toEqual(['Take profit', 'Stop loss', 'Buy']);
    expect(trades[1]).toMatchObject({ date: '2025-12-26', price: 95, change: -5.2 });
  });
});

describe('a stock with a short history', () => {
  it('gets no result instead of a return of 0% (IND-E9)', () => {
    const equity = Array.from({ length: 12 }, (_, i) => ({ date: `2026-12-${10 + i}`, value: 10000 }));
    const answer = {
      symbol: 'NEWCO', benchmarkSymbol: 'SPY', strategy: 'sma', from: '2026-12-10', to: '2026-12-21',
      target: { equity, trades: [], metrics: { finalValue: 10000, totalReturn: 0, maxDrawdown: 0 } },
      benchmark: { equity, trades: [], metrics: { finalValue: 10000, totalReturn: 0, maxDrawdown: 0 } },
    };
    const run = { initialCapital: 10000, stopLossPct: 0, takeProfitPct: 0 };
    expect(backtestView(answer, run).missing).toBe('Not enough history. This strategy needs at least 21 daily prices and there are 12.');
    const longer = { ...answer, target: { ...answer.target, equity: [...equity, ...equity] } };
    expect(backtestView(longer, run).missing).toBeNull();
  });

  it('is told how many prices the model check needs', () => {
    expect(evaluationProblem({ status: 500, message: 'Need at least 100 bars for 4 folds of horizon 10; got 12.' }))
      .toBe('Not enough history for a check of the models. It needs 100 daily prices and this stock has 12.');
    expect(evaluationProblem({ status: 500, message: 'No stock found.' })).toBe('No stock found.');
    expect(evaluationProblem({ message: 'Failed to fetch' })).toMatch(/^The server could not be reached/);
  });
});

describe('a check of the models on past prices', () => {
  const answer = {
    symbol: 'AAPL', range: '2y', horizon: 10, folds: 4,
    forecasts: [
      { model: 'steady', label: 'Last price kept (used now)', folds: 4, mae: 4, rmse: 5, mape: 1.6, directionalAccuracy: null },
      { model: 'drift', label: 'One-year trend (old method)', folds: 4, mae: 4.2, rmse: 5.1, mape: 1.7, directionalAccuracy: 0.55 },
    ],
    baseline: { model: 'naive', folds: 4, mae: 4, rmse: 5, mape: 1.6, directionalAccuracy: 0.3 },
    strategy: {
      indicator: 'sma', from: '2026-05-20', to: '2026-12-24', testBars: 151, strategyReturn: -2.5, buyHoldReturn: 6, completedTrades: 0, winRate: null, maxDrawdown: -8, sizing: 'Sizes.',
    },
    directional: { probUp: 0.53, accuracy: 0.45, testSamples: 53, baselineUpShare: 0.47, horizon: 5 },
  };

  it('compares the forecast in use with the old methods and with the more common direction', () => {
    const view = evaluationView(answer);
    expect(view.title).toBe('AAPL, 2 years of daily prices');
    expect(view.rows.map(({ name, miss, direction }) => [name, miss, direction])).toEqual([
      ['Last price kept (used now)', 4, 'No direction call'], ['One-year trend (old method)', 4.2, '55%'], ['Always guessing "down"', null, '70%'],
    ]);
  });

  it('does not list the last price twice: the server sends it as the forecast and again as the baseline', () => {
    expect(evaluationView(answer).rows.filter((row) => row.miss === answer.baseline.mae)).toHaveLength(1);
  });

  it('does not claim skill from a few tests', () => {
    expect(evaluationView(answer).note).toBe('Each model forecast 10 trading days, 4 times, without seeing those days. That is too few to tell skill from luck.');
  });

  it('keeps the strategy test apart, with its own dates', () => {
    expect(evaluationView(answer).strategy).toMatchObject({
      title: '20-bar moving average, May 20, 2026 to Dec 24, 2026', winners: 'No completed trade', result: -2.5, hold: 6,
    });
    const traded = { ...answer, strategy: { ...answer.strategy, completedTrades: 9, winRate: 4 / 9 } };
    expect(evaluationView(traded).strategy.winners).toBe('4 of 9');
  });

  it('shows the up/down model with its record on this stock, and no number when it could not be trained (IND-E9)', () => {
    expect(evaluationView(answer).upDown).toEqual({
      chance: '53% chance of a rise in the next 5 trading days.',
      record: 'On this stock it was right on 45% of 53 past days it had not seen. Always guessing "down" was right on 53%.',
    });
    expect(evaluationView({ ...answer, directional: { ...answer.directional, probUp: null } }).upDown).toBeNull();
    expect(evaluationView({ ...answer, directional: null }).upDown).toBeNull();
  });
});
