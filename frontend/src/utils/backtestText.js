// Turns the answers of the Advanced Lab into the lines and figures it shows.
import { directionView, notEnoughHistory, simpleGuess, strategyOf } from './analysisText.js';
import { loadProblem, normalizeTicker, parseCapital } from './dashboardState.js';
import { formatDay, formatNumber, formatPrice, formatShare } from './format.js';

export const BACKTEST_PERIODS = [
  { label: '1 year', value: '1y' },
  { label: '2 years', value: '2y' },
  { label: '5 years', value: '5y' },
  { label: '10 years', value: '10y' },
  { label: 'All years', value: 'max' },
];

const percent = (text) => (String(text).trim() === '' ? 0 : Number(text)); // an empty field turns it off
const isPercent = (value) => value >= 0 && value < 100;

/** The request for one run, or what is wrong with the form. */
export function readBacktest({ symbol, benchmark, period, strategy, capital, stopLoss, takeProfit }) {
  const ticker = normalizeTicker(symbol);
  const initialCapital = parseCapital(capital);
  const [stopLossPct, takeProfitPct] = [percent(stopLoss), percent(takeProfit)];
  if (!ticker) return { problem: 'Enter a ticker.' };
  if (initialCapital == null) return { problem: 'Enter a starting amount above zero and no more than 1 billion.' };
  if (!isPercent(stopLossPct) || !isPercent(takeProfitPct)) return { problem: 'Stop loss and take profit go from 0 to 99%.' };
  return { run: { symbol: ticker, benchmark, period, strategy, initialCapital, stopLossPct, takeProfitPct } };
}

const titleOf = (name, { from, to }) => `${name}, ${formatDay(from)} to ${formatDay(to)}`;
const strategyName = (id) => strategyOf(id)?.label ?? id;

const TRADES = { BUY: 'Buy', SELL: 'Sell', STOP: 'Stop loss', TARGET: 'Take profit' };

/** `run` is the request the answer belongs to; the form may already say something else. */
export function backtestView(answer, run) {
  const { target, benchmark } = answer;
  const needed = strategyOf(answer.strategy)?.bars ?? 0;
  const count = target.equity.length;
  const held = new Map(benchmark.equity.map((row) => [row.date, row.value]));
  const limit = (name, value) => (value ? `${name} ${formatNumber(value)}%` : `no ${name}`);
  const limits = `${limit('stop loss', run.stopLossPct)}, ${limit('take profit', run.takeProfitPct)}.`;
  return {
    title: titleOf(`${answer.symbol}, ${strategyName(answer.strategy)}`, answer),
    rules: `Started with ${formatPrice(run.initialCapital)}. ${limits[0].toUpperCase()}${limits.slice(1)} ${answer.sizing ?? ''}`.trim(),
    // Earlier prices are used too, so a short period without a trade is only too short when the stock is new.
    missing: !target.trades.length && count < needed
      ? `Not enough history. This strategy needs at least ${needed} daily prices and there are ${count}.` : null,
    benchmark: answer.benchmarkSymbol,
    rows: target.equity.map(({ date, value }) => ({ date, strategy: value, benchmark: held.get(date) ?? null })),
    trades: target.trades.toReversed().map(({ type, date, price, changePct }) => ({ what: TRADES[type] ?? type, date, price, change: changePct })),
    finalValue: target.metrics.finalValue,
    totalReturn: target.metrics.totalReturn,
    maxDrawdown: target.metrics.maxDrawdown,
    benchmarkReturn: benchmark.metrics.totalReturn,
  };
}

/** Why the models could not be checked, for the reader. */
export function evaluationProblem(error) {
  const [, needed, count] = /^Need at least (\d+) bars .*got (\d+)/.exec(error.message ?? '') ?? [];
  return needed ? notEnoughHistory('a check of the models', { requiredCloseCount: needed, validCloseCount: count }) : loadProblem(error);
}

/**
 * How the forecast, the methods used before it, one strategy and the up/down model did on past prices they had not seen.
 * `baseline` is the last price kept, which is what the forecast in use does too, so only its share of rises is shown.
 */
export function evaluationView({ symbol, range, horizon, folds, forecasts, baseline, strategy, directional }) {
  const row = (name, { mae, rmse, mape }, direction) => ({ name, miss: mae, missPercent: mape, rmse, direction });
  const rows = forecasts.map((item) => (
    row(item.label, item, item.directionalAccuracy == null ? 'No direction call' : formatShare(item.directionalAccuracy))));
  if (baseline.directionalAccuracy != null) {
    // The server sends the share of rises; the simple guess is whichever direction was more common.
    const guess = simpleGuess(baseline.directionalAccuracy);
    rows.push(row(`Always guessing "${guess.word}"`, { mae: null, rmse: null, mape: null }, formatShare(guess.share)));
  }
  const period = BACKTEST_PERIODS.find((item) => item.value === range)?.label ?? range;
  const { completedTrades, winRate } = strategy;
  return {
    title: `${symbol}, ${period.toLowerCase()} of daily prices`,
    note: `Each model forecast ${horizon} trading days, ${folds} times, without seeing those days. That is too few to tell skill from luck.`,
    rows,
    strategy: {
      title: titleOf(strategyName(strategy.indicator), strategy),
      result: strategy.strategyReturn,
      hold: strategy.buyHoldReturn,
      winners: completedTrades ? `${Math.round(winRate * completedTrades)} of ${completedTrades}` : 'No completed trade',
      maxDrawdown: strategy.maxDrawdown,
      sizing: strategy.sizing ?? '',
    },
    upDown: directionView(directional),
  };
}
