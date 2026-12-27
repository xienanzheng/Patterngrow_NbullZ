// The forecast: the last price, with a range as wide as this stock's own recent days suggest. Nothing tested
// beat assuming that the price stays put, so it names no direction. Rules and results: docs/forecast-test.md.

import { hasClose, sessionDate } from './backtesting.js';
import { addTradingDays, finishedSessions, tradingCalendar } from './tradingDays.js';

export const FORECAST_MODEL = 'steady';
// Names still found in saved settings, old links and the forecast record.
export const RETIRED_MODELS = ['drift', 'ar', 'montecarlo', 'holt', 'simple', 'arima', 'prophet'];
export const resolveForecastModel = (name) => (RETIRED_MODELS.includes(name) ? FORECAST_MODEL : name);

// Fewest finished days with a price for a forecast. The daily job asks the same of its model.
export const MIN_FORECAST_DAYS = 126;

const isPrice = (value) => Number(value) > 0 && Number.isFinite(Number(value));

/** How far each day moved, newest first: the true range less half the return, so that a fall counts for more than a rise. */
function dayMoves(days) {
  return days.slice(1).map(({ high, low, close }, i) => {
    const prices = [days[i].close, close].map(Number);
    const change = Math.log(prices[1] / prices[0]);
    // Mutual funds have one price a day, so their high and low are equal and say nothing about the day.
    if (!isPrice(high) || !isPrice(low) || Number(high) === Number(low)) return 1.75 * Math.abs(change) - 0.5 * change;
    prices.push(Number(high), Number(low));
    return Math.log(Math.max(...prices) / Math.min(...prices)) - 0.5 * change;
  }).reverse();
}

/**
 * Half the width of the 80% range, in logs, for each of the next `horizon` days. Day j back counts 1 / (j + h)^2, so a
 * near day leans on the latest moves and a far one on many. It never narrows further out.
 */
function halfWidths(moves, horizon) {
  let widest = 0.001;
  return Array.from({ length: horizon }, (_, i) => {
    const h = i + 1;
    let total = 0;
    let weights = 0;
    moves.forEach((move, k) => {
      const weight = 1 / (k + 1 + h) ** 2;
      total += weight * move;
      weights += weight;
    });
    widest = Math.max(widest, (0.87 * Math.sqrt(h) * total) / weights);
    return widest;
  });
}

/**
 * One point for each of the next `days` trading days: `value` is the last price, `lower` and `upper` the 80% range,
 * with the 68 and 95% ones beside it. Empty when there is not enough history. `points` are daily bars, oldest first.
 */
export function predictFuturePrices(points, days = 60, now = new Date()) {
  const bars = points.filter(hasClose);
  // A session still trading sets the last price, but its range so far says little about a whole day.
  const finished = finishedSessions(bars, now);
  if (finished.length < MIN_FORECAST_DAYS) return [];

  const last = Number(bars.at(-1).close);
  // Dates run from the exchange day of the last bar with a price. An unknown exchange counts weekdays.
  const lastDay = sessionDate(bars.at(-1));
  const calendar = tradingCalendar(bars);
  return halfWidths(dayMoves(finished), days).map((width, i) => {
    const edge = (z) => last * Math.exp((z / 1.282) * width);
    return {
      date: addTradingDays(lastDay, i + 1, calendar),
      value: last,
      lower: edge(-1.282),
      upper: edge(1.282),
      lower68: edge(-0.994),
      upper68: edge(0.994),
      lower95: edge(-1.960),
      upper95: edge(1.960),
    };
  });
}

// ---------------------------------------------------------------------------
// The two methods the site used before, which /evaluate still compares with it
// ---------------------------------------------------------------------------
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const logReturns = (closes) => {
  const out = [];
  for (let i = 1; i < closes.length; i += 1) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
};

export function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = M[r][col] / M[col][col];
      for (let c = col; c <= n; c += 1) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / M[i][i]);
}

// Fit AR(p) via OLS on the normal equations: x_t = c + φ1·x_{t-1} + … + φp·x_{t-p}.
export function fitAR(series, p) {
  const n = series.length;
  if (p < 1 || n <= p + 2) return null;
  const k = p + 1;
  const XtX = Array.from({ length: k }, () => new Array(k).fill(0));
  const Xty = new Array(k).fill(0);
  for (let t = p; t < n; t += 1) {
    const x = [1];
    for (let j = 1; j <= p; j += 1) x.push(series[t - j]);
    for (let a = 0; a < k; a += 1) {
      Xty[a] += x[a] * series[t];
      for (let b = 0; b < k; b += 1) XtX[a][b] += x[a] * x[b];
    }
  }
  const beta = solveLinearSystem(XtX, Xty);
  if (!beta) return null;
  return { intercept: beta[0], coefficients: beta.slice(1) };
}

function continueReturns(bars, nextReturns) {
  const closes = bars.map((row) => Number(row.close));
  let price = closes.at(-1);
  return nextReturns(logReturns(closes)).map((r) => {
    price *= Math.exp(r);
    return price;
  });
}

function averageReturn(returns, days) {
  const average = mean(returns);
  return Array.from({ length: days }, () => average);
}

function autoregression(returns, days) {
  const p = Math.min(5, Math.floor(returns.length / 20) || 1);
  const fit = fitAR(returns, p);
  if (!fit) return averageReturn(returns, days);
  const buf = returns.slice(-p);
  for (let h = 0; h < days; h += 1) {
    buf.push(fit.coefficients.reduce((sum, phi, j) => sum + phi * buf[buf.length - 1 - j], fit.intercept));
  }
  return buf.slice(p);
}

/** What /evaluate compares. `predict` takes daily bars that all have a price and gives one for each of the next `days`. */
export const EVALUATED_METHODS = {
  [FORECAST_MODEL]: {
    label: 'Last price kept (used now)',
    predict: (bars, days) => predictFuturePrices(bars, days).map((point) => point.value),
  },
  drift: {
    label: 'One-year trend (old method)',
    predict: (bars, days) => continueReturns(bars, (returns) => averageReturn(returns, days)),
  },
  ar: {
    label: 'Autoregression (old method)',
    predict: (bars, days) => continueReturns(bars, (returns) => autoregression(returns, days)),
  },
};
