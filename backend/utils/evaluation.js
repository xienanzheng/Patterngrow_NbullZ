// Walk-forward evaluation. Everything here is deliberately out-of-sample:
// a fold's model only ever sees that fold's train slice.

import {
  backtestStrategy,
  hasClose,
  POSITION_SIZING,
  runBuyAndHoldSimulationDetailed,
  runTradingSimulationDetailed,
  sessionDate,
} from './backtesting.js';
import { EVALUATED_METHODS, MIN_FORECAST_DAYS } from './predictions.js';

// The site forecasts from one year of daily bars, so every method gets one here too.
const YEAR_OF_BARS = 252;

// The route answers with this status and message.
const tooFewBars = (message) => Object.assign(new Error(message), { status: 422 });

// Rows without a close are dropped here, so no fold ever reads one as a price of $0.
export function walkForwardSplits(rows, { folds = 4, horizon = 10, minTrain = MIN_FORECAST_DAYS } = {}) {
  const history = rows.filter(hasClose);
  const n = history.length;
  const required = minTrain + folds * horizon;
  if (n < required) {
    throw tooFewBars(`Need at least ${required} bars for ${folds} folds of horizon ${horizon}; got ${n}.`);
  }
  const splits = [];
  for (let k = folds; k >= 1; k -= 1) {
    const testEnd = n - (k - 1) * horizon;
    const testStart = testEnd - horizon;
    splits.push({ train: history.slice(0, testStart), test: history.slice(testStart, testEnd) });
  }
  return splits;
}

export function forecastMetrics(predicted, actual, lastTrainClose) {
  const n = Math.min(predicted.length, actual.length);
  if (n === 0 || !Number.isFinite(lastTrainClose)) {
    return { mae: null, rmse: null, mape: null, directionalAccuracy: null };
  }
  let absSum = 0;
  let sqSum = 0;
  let pctSum = 0;
  let pctCount = 0;
  let dirHits = 0;
  let dirCount = 0;
  for (let i = 0; i < n; i += 1) {
    const err = predicted[i] - actual[i];
    absSum += Math.abs(err);
    sqSum += err * err;
    if (actual[i] !== 0) {
      pctSum += Math.abs(err / actual[i]);
      pctCount += 1;
    }
    // A forecast equal to the last price makes no direction call, and an unchanged price has none to compare.
    const [called, moved] = [Math.sign(predicted[i] - lastTrainClose), Math.sign(actual[i] - lastTrainClose)];
    if (called && moved) {
      dirCount += 1;
      if (called === moved) dirHits += 1;
    }
  }
  return {
    mae: absSum / n,
    rmse: Math.sqrt(sqSum / n),
    mape: pctCount ? (pctSum / pctCount) * 100 : null,
    directionalAccuracy: dirCount ? dirHits / dirCount : null,
  };
}

function averageMetrics(perFold) {
  const avg = (key) => {
    const vals = perFold.map((f) => f[key]).filter((v) => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  return {
    mae: avg('mae'),
    rmse: avg('rmse'),
    mape: avg('mape'),
    directionalAccuracy: avg('directionalAccuracy'),
  };
}

export function evaluateForecastModel(history, model, { folds = 4, horizon = 10 } = {}) {
  const splits = walkForwardSplits(history, { folds, horizon });
  const perFold = splits.map(({ train, test }) => {
    const lastTrainClose = Number(train.at(-1).close);
    const predicted = EVALUATED_METHODS[model].predict(train.slice(-YEAR_OF_BARS), horizon);
    const actual = test.map((r) => Number(r.close));
    return forecastMetrics(predicted, actual, lastTrainClose);
  });
  // Report only folds that actually contributed metrics, so the payload
  // never claims more out-of-sample coverage than was used.
  const contributing = perFold.filter((f) => f.mae != null).length;
  return { model, folds: contributing, horizon, ...averageMetrics(perFold) };
}

export function evaluateNaiveBaseline(history, { folds = 4, horizon = 10 } = {}) {
  const splits = walkForwardSplits(history, { folds, horizon });
  const perFold = splits.map(({ train, test }) => {
    const last = Number(train.at(-1).close);
    const actual = test.map((r) => Number(r.close));
    const base = forecastMetrics(actual.map(() => last), actual, last);
    // Flat forecasts have no direction; report the always-up baseline instead.
    let up = 0;
    let count = 0;
    actual.forEach((a) => {
      if (a !== last) {
        count += 1;
        if (a > last) up += 1;
      }
    });
    return { ...base, directionalAccuracy: count ? up / count : null };
  });
  const contributing = perFold.filter((f) => f.mae != null).length;
  return { model: 'naive', folds: contributing, horizon, ...averageMetrics(perFold) };
}

// `startingValue` is the capital before the first row, so a loss on day one counts.
export function maxDrawdownPct(portfolio, startingValue = -Infinity) {
  let peak = startingValue;
  let maxDd = 0;
  portfolio.forEach(({ value }) => {
    if (value > peak) peak = value;
    if (peak > 0) maxDd = Math.min(maxDd, (value - peak) / peak);
  });
  return maxDd * 100;
}

export function evaluateStrategy(rows, indicator, {
  initialCapital = 10000,
  trainFraction = 0.7,
  transactionCostPct = 0.001,
  slippagePct = 0.0005,
  stopLossPct = null,
  weights = null,
} = {}) {
  const history = rows.filter(hasClose);
  if (history.length < 40) throw tooFewBars('Need at least 40 bars to evaluate a strategy.');
  const splitIdx = Math.floor(history.length * trainFraction);
  // Indicators in this codebase are strictly backward-looking, so computing
  // signals over the full series uses no future data at any bar; only the
  // held-out window is simulated.
  const { signals } = backtestStrategy(history, indicator, { weights });
  const testHistory = history.slice(splitIdx);
  const costs = { transactionCostPct, slippagePct };
  // The signal of the final training bar can execute at the first held-out open,
  // which is also where buy and hold starts.
  const { portfolio, trades, costsPaid, roundTrips } = runTradingSimulationDetailed(
    testHistory,
    signals.slice(splitIdx),
    initialCapital,
    { ...costs, stopLossPct, priorSignal: signals[splitIdx - 1] },
  );
  const buyHold = runBuyAndHoldSimulationDetailed(testHistory, initialCapital, costs);
  const returnPct = (values) => ((values.at(-1).value - initialCapital) / initialCapital) * 100;
  const wins = roundTrips.filter((trip) => trip.proceeds > trip.cost).length;
  return {
    indicator,
    from: sessionDate(testHistory[0]),
    to: sessionDate(testHistory.at(-1)),
    testBars: testHistory.length,
    strategyReturn: returnPct(portfolio),
    buyHoldReturn: returnPct(buyHold.portfolio),
    // A completed trade runs from the first buy until nothing is held.
    completedTrades: roundTrips.length,
    winRate: roundTrips.length ? wins / roundTrips.length : null,
    maxDrawdown: maxDrawdownPct(portfolio, initialCapital),
    trades: trades.length,
    costsPaid,
    sizing: POSITION_SIZING,
  };
}
