// Backtesting utilities ported from the Streamlit version.

import {
  calculateADX,
  calculateBollingerBands,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateStochasticOscillator,
  ema,
} from './indicators.js';

const getClose = (row) => Number(row.close);

// A blank close is a gap in the feed, not a price of $0 (Number(null) is 0).
export const hasClose = (row) => Number.isFinite(Number(row?.close)) && Number(row.close) > 0;

const dateFormats = new Map();

// The exchange's own calendar date for a bar. A Sydney session starts on the UTC day before.
export function sessionDate(row) {
  const zone = row.datePrecision === 'timestamp' ? row.exchangeTimezone : null;
  if (!zone) return String(row.date).slice(0, 10);
  if (!dateFormats.has(zone)) {
    let format = null;
    try {
      // Swedish dates are written YYYY-MM-DD.
      format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      // An unknown zone name falls back to the UTC date.
    }
    dateFormats.set(zone, format);
  }
  return dateFormats.get(zone)?.format(new Date(row.date)) ?? String(row.date).slice(0, 10);
}

// Where a stands against b: 1 above, -1 below, 0 level. The average of an unchanged
// price can differ from it in the last binary digit; that is level, not a move.
export const side = (a, b, scale) => (Math.abs(a - b) <= scale * 1e-9 ? 0 : Math.sign(a - b));

// Standard crossover: level counts as the near side, so a move away from level is a cross.
function crossing(previousSide, currentSide) {
  if (previousSide <= 0 && currentSide > 0) return 1;
  if (previousSide >= 0 && currentSide < 0) return -1;
  return 0;
}

export const DEFAULT_ENSEMBLE_WEIGHTS = { sma: 0.2, rsi: 0.2, macd: 0.2, bollinger: 0.15, stochastic: 0.15, adx: 0.1 };

// Remove binary floating-point noise before evaluating score thresholds. This
// precision is deliberately much finer than the presentation's usual 3 digits.
export const ENSEMBLE_SCORE_PRECISION = 12;
export const roundEnsembleScore = (score) => Number(score.toFixed(ENSEMBLE_SCORE_PRECISION));

// Conviction label boundaries — the thresholds that map a [-1,+1] ensemble
// score to a human-readable rating. Changing these shifts how aggressively
// the system calls Strong Buy vs Buy vs Neutral.
export const CONVICTION_THRESHOLDS = {
  STRONG_BUY:   0.60,
  MEDIUM_BUY:   0.35,
  BUY:          0.15,
  NEUTRAL_LOW: -0.15,
  SELL:        -0.35,
  MEDIUM_SELL: -0.60,
};

// Ensemble strategy: score must cross these levels to fire entry/exit signals.
export const ENSEMBLE_SIGNAL_THRESHOLDS = {
  ENTRY:             0.3,    // prev < ENTRY && curr >= ENTRY → buy signal
  EXIT:             -0.3,    // prev > EXIT  && curr <= EXIT  → sell signal
  STRONG_BUY_SCORE:  0.6,
  MEDIUM_BUY_SCORE:  0.45,
  STRONG_SELL_SCORE: -0.6,
  MEDIUM_SELL_SCORE: -0.45,
};

export const SIGNAL_POSITION_FRACS = {
  strong: 1.0,
  medium: 0.5,
  weak:   0.25,
};

// Below this share of the account a holding is closed and a top-up is skipped, so
// partial sells cannot leave a sliver behind that still counts as being invested.
const MIN_POSITION_FRAC = 0.01;

export const POSITION_SIZING = 'A strong, medium or weak buy signal raises the holding to 100%, 50% or 25% of the account, a strong, medium or weak sell signal sells 100%, 50% or 25% of the shares held, and amounts under 1% of the account are neither bought nor kept.';

export function normalizeEnsembleWeights(weights) {
  const supplied = weights && typeof weights === 'object' ? weights : {};
  const merged = {};
  let sum = 0;
  for (const key of Object.keys(DEFAULT_ENSEMBLE_WEIGHTS)) {
    const raw = supplied[key];
    // Omitted keys keep their default weight — a partial override tweaks the
    // mix instead of silently zeroing the other five indicators.
    const value = Number(raw);
    merged[key] = raw == null ? DEFAULT_ENSEMBLE_WEIGHTS[key] : Number.isFinite(value) ? Math.max(0, value) : 0;
    sum += merged[key];
  }
  // Defaults must follow the same arithmetic path whether supplied explicitly,
  // omitted, or selected as the all-zero fallback.
  if (sum <= 0) return normalizeEnsembleWeights(DEFAULT_ENSEMBLE_WEIGHTS);
  Object.keys(merged).forEach((key) => {
    merged[key] /= sum;
  });
  return merged;
}

// Fewest daily closes for a score, which is when its slowest input, the MACD signal line, begins: 26 + 9 - 1.
export const MIN_MODEL_BARS = 34;

const MEASUREMENTS = [
  'close', 'sma20', 'rsi14', 'rsiSmoothed3', 'macd', 'macdSignal', 'macdDivergence',
  'bollingerUpper', 'bollingerLower', 'stochasticK14', 'adx14', 'plusDI', 'minusDI',
];
export const NO_MEASUREMENTS = Object.fromEntries(MEASUREMENTS.map((key) => [key, null]));

/** What the score reads on each bar; `null` where an indicator has no value yet. */
export function ensembleMeasurements(points) {
  const sma = calculateSMA(points);
  const rsi = calculateRSI(points);
  const rsiSmoothed = ema(rsi, 3);
  const { macd, signal } = calculateMACD(points);
  const bands = calculateBollingerBands(points);
  const { percentK } = calculateStochasticOscillator(points);
  const { adx, plusDI, minusDI } = calculateADX(points);

  return points.map((row, i) => ({
    close: hasClose(row) ? getClose(row) : null,
    sma20: sma[i],
    rsi14: rsi[i],
    rsiSmoothed3: rsiSmoothed[i],
    macd: macd[i],
    macdSignal: signal[i],
    macdDivergence: macd[i] == null || signal[i] == null ? null : macd[i] - signal[i],
    bollingerUpper: bands.upper[i],
    bollingerLower: bands.lower[i],
    stochasticK14: percentK[i],
    adx14: adx[i],
    plusDI: plusDI[i],
    minusDI: minusDI[i],
  }));
}

/** The vote of each indicator on one bar: 1 for up, -1 for down, 0 when level, in between or without a reading. */
export function ensembleVotes({
  close, sma20, rsiSmoothed3, macd, macdSignal, bollingerUpper, bollingerLower, stochasticK14, adx14, plusDI, minusDI,
}) {
  // Low readings count as up: the price may recover.
  const reversal = (value, low, high) => (value == null || low == null || high == null ? 0 : value < low ? 1 : value > high ? -1 : 0);
  return {
    sma: close == null || sma20 == null ? 0 : side(close, sma20, close),
    rsi: reversal(rsiSmoothed3, 30, 70),
    macd: macd == null || macdSignal == null ? 0 : side(macd, macdSignal, close ?? 0),
    bollinger: reversal(close, bollingerLower, bollingerUpper),
    stochastic: reversal(stochasticK14, 20, 80),
    adx: adx14 == null || adx14 < 25 ? 0 : side(plusDI, minusDI, 100),
  };
}

// Per-bar weighted vote in [-1, 1] across the six indicators, as computeConvictionScore gives for the latest bar.
export function computeEnsembleScoreSeries(points, weights) {
  const w = normalizeEnsembleWeights(weights);
  return ensembleMeasurements(points).map((measurements, i) => {
    if (i + 1 < MIN_MODEL_BARS) return 0;
    const votes = Object.entries(ensembleVotes(measurements));
    return roundEnsembleScore(votes.reduce((sum, [key, vote]) => sum + w[key] * vote, 0));
  });
}

/** What backtestStrategy can follow. VWAP is only drawn. */
export const STRATEGIES = ['sma', 'rsi', 'macd', 'bollinger', 'stochastic', 'ensemble'];

// Signals come back one per input row. Rows without a close are left out of the
// calculation and marked 'hold', so signals[i] always belongs to points[i].
export function backtestStrategy(points, indicator, options = {}) {
  const rows = points.filter(hasClose);
  const result = strategySignals(rows, indicator, options);
  if (rows.length === points.length) return result;
  let used = 0;
  const source = points.map((row) => (hasClose(row) ? used++ : null));
  const align = (series, blank) => source.map((index) => (index == null ? blank() : series[index]));
  return {
    signals: align(result.signals, () => ({ signal: 'hold', numericSignal: 0 })),
    context: Object.fromEntries(
      Object.entries(result.context).map(([name, series]) => [name, align(series, () => null)]),
    ),
  };
}

function strategySignals(points, indicator, options) {
  const signals = points.map(() => ({ signal: 'hold', numericSignal: 0 }));
  const closes = points.map(getClose);

  if (indicator === 'ensemble') {
    const score = computeEnsembleScoreSeries(points, options.weights);
    const { ENTRY, EXIT, STRONG_BUY_SCORE, MEDIUM_BUY_SCORE, STRONG_SELL_SCORE, MEDIUM_SELL_SCORE } = ENSEMBLE_SIGNAL_THRESHOLDS;
    for (let i = 1; i < points.length; i += 1) {
      const prev = score[i - 1];
      const curr = score[i];
      if (prev < ENTRY && curr >= ENTRY) {
        const label = curr >= STRONG_BUY_SCORE ? 'buy_strong' : curr >= MEDIUM_BUY_SCORE ? 'buy_medium' : 'buy_weak';
        signals[i] = { signal: label, numericSignal: 1 };
      } else if (prev > EXIT && curr <= EXIT) {
        const label = curr <= STRONG_SELL_SCORE ? 'sell_strong' : curr <= MEDIUM_SELL_SCORE ? 'sell_medium' : 'sell_weak';
        signals[i] = { signal: label, numericSignal: -1 };
      }
    }
    return { signals, context: { score } };
  }

  if (indicator === 'sma') {
    const sma = calculateSMA(points);
    for (let i = 1; i < points.length; i += 1) {
      if (sma[i - 1] == null || sma[i] == null) continue;
      const cross = crossing(side(closes[i - 1], sma[i - 1], closes[i]), side(closes[i], sma[i], closes[i]));
      if (cross < 0) {
        const diff = sma[i] - closes[i];
        let label = 'sell_weak';
        if (diff > closes[i] * 0.02) label = 'sell_strong';
        else if (diff > closes[i] * 0.005) label = 'sell_medium';
        signals[i] = { signal: label, numericSignal: -1 };
      } else if (cross > 0) {
        const diff = closes[i] - sma[i];
        let label = 'buy_weak';
        if (diff > closes[i] * 0.02) label = 'buy_strong';
        else if (diff > closes[i] * 0.005) label = 'buy_medium';
        signals[i] = { signal: label, numericSignal: 1 };
      }
    }
    return { signals, context: { sma } };
  }

  if (indicator === 'rsi') {
    const rsi = calculateRSI(points);
    for (let i = 0; i < points.length; i += 1) {
      const value = rsi[i];
      if (value == null) continue;
      if (value < 30) {
        const diff = 30 - value;
        let label = 'buy_weak';
        if (diff > 10) label = 'buy_strong';
        else if (diff > 5) label = 'buy_medium';
        signals[i] = { signal: label, numericSignal: 1 };
      } else if (value > 70) {
        const diff = value - 70;
        let label = 'sell_weak';
        if (diff > 10) label = 'sell_strong';
        else if (diff > 5) label = 'sell_medium';
        signals[i] = { signal: label, numericSignal: -1 };
      }
    }
    return { signals, context: { rsi } };
  }

  if (indicator === 'macd') {
    const { macd, signal } = calculateMACD(points);
    for (let i = 1; i < points.length; i += 1) {
      if (macd[i - 1] == null || signal[i - 1] == null || macd[i] == null || signal[i] == null) continue;

      const cross = crossing(side(macd[i - 1], signal[i - 1], closes[i]), side(macd[i], signal[i], closes[i]));
      if (cross > 0) {
        const diff = macd[i] - signal[i];
        let label = 'buy_weak';
        if (diff > closes[i] * 0.001) label = 'buy_strong';
        else if (diff > closes[i] * 0.0002) label = 'buy_medium';
        signals[i] = { signal: label, numericSignal: 1 };
      } else if (cross < 0) {
        const diff = signal[i] - macd[i];
        let label = 'sell_weak';
        if (diff > closes[i] * 0.001) label = 'sell_strong';
        else if (diff > closes[i] * 0.0002) label = 'sell_medium';
        signals[i] = { signal: label, numericSignal: -1 };
      }
    }
    return { signals, context: { macd, signal } };
  }

  if (indicator === 'bollinger') {
    const bands = calculateBollingerBands(points);
    for (let i = 0; i < points.length; i += 1) {
      const upper = bands.upper[i];
      const lower = bands.lower[i];
      const close = closes[i];
      if (upper == null || lower == null) continue;
      if (close < lower) {
        const diff = lower - close;
        let label = 'buy_weak';
        if (diff > close * 0.01) label = 'buy_strong';
        else if (diff > close * 0.002) label = 'buy_medium';
        signals[i] = { signal: label, numericSignal: 1 };
      } else if (close > upper) {
        const diff = close - upper;
        let label = 'sell_weak';
        if (diff > close * 0.01) label = 'sell_strong';
        else if (diff > close * 0.002) label = 'sell_medium';
        signals[i] = { signal: label, numericSignal: -1 };
      }
    }
    return { signals, context: bands };
  }

  if (indicator === 'stochastic') {
    const { percentK, percentD } = calculateStochasticOscillator(points);
    for (let i = 1; i < points.length; i += 1) {
      const prevK = percentK[i - 1];
      const prevD = percentD[i - 1];
      const currK = percentK[i];
      const currD = percentD[i];
      if (prevK == null || prevD == null || currK == null || currD == null) continue;

      const cross = crossing(side(prevK, prevD, 100), side(currK, currD, 100));
      if (cross > 0 && currK < 20) {
        const diff = 20 - currK;
        let label = 'buy_weak';
        if (diff > 10) label = 'buy_strong';
        else if (diff > 5) label = 'buy_medium';
        signals[i] = { signal: label, numericSignal: 1 };
      } else if (cross < 0 && currK > 80) {
        const diff = currK - 80;
        let label = 'sell_weak';
        if (diff > 10) label = 'sell_strong';
        else if (diff > 5) label = 'sell_medium';
        signals[i] = { signal: label, numericSignal: -1 };
      }
    }
    return { signals, context: { percentK, percentD } };
  }

  return { signals, context: {} };
}

function signalWeight(signal) {
  if (signal.endsWith('strong')) return SIGNAL_POSITION_FRACS.strong;
  if (signal.endsWith('medium')) return SIGNAL_POSITION_FRACS.medium;
  if (signal.endsWith('weak')) return SIGNAL_POSITION_FRACS.weak;
  return 1;
}

// The bar's own range when it is complete; otherwise only its close is known.
function barRange(row) {
  const close = getClose(row);
  const [open, high, low] = [row.open, row.high, row.low].map(Number);
  if (![open, high, low].every((price) => Number.isFinite(price) && price > 0)) {
    return { open: null, high: close, low: close };
  }
  return { open, high: Math.max(open, high, close), low: Math.min(open, low, close) };
}

// `options.priorSignal` is the signal of the bar before points[0], so a run that starts
// partway through a history can act on it at its first open.
export function runTradingSimulationDetailed(points, signals, initialCapital, options = {}) {
  const {
    transactionCostPct = 0.001, slippagePct = 0.0005, stopLossPct = null, takeProfitPct = null, priorSignal = null,
  } = options;
  const portfolio = [];
  const trades = [];
  // One entry per completed trade, from the first buy until nothing is held.
  const roundTrips = [];
  let cash = initialCapital;
  let shares = 0;
  let entryPrice = null; // average price paid per share held
  let trip = null;
  let costsPaid = 0;
  let value = initialCapital;
  let pendingSignal = priorSignal;

  const buy = (date, price, weight) => {
    const equity = cash + shares * price;
    const toInvest = Math.min(cash, equity * weight - shares * price);
    if (toInvest <= 0 || toInvest < equity * MIN_POSITION_FRAC) return;
    const execPrice = price * (1 + slippagePct);
    const fee = toInvest * transactionCostPct;
    const purchased = (toInvest - fee) / execPrice;
    entryPrice = ((entryPrice ?? 0) * shares + execPrice * purchased) / (shares + purchased);
    shares += purchased;
    cash -= toInvest;
    costsPaid += fee;
    trip ??= { entryDate: date, cost: 0, proceeds: 0 };
    trip.cost += toInvest;
    trades.push({ type: 'buy', date, price: execPrice });
  };

  const sell = (type, date, price, weight, slippage = slippagePct) => {
    const left = shares * (1 - weight) * price;
    const quantity = left < (cash + shares * price) * MIN_POSITION_FRAC ? shares : shares * weight;
    const execPrice = price * (1 - slippage);
    const fee = quantity * execPrice * transactionCostPct;
    const proceeds = quantity * execPrice - fee;
    // Net of both commissions, so a gain smaller than the fees is a loss.
    const costPerShare = entryPrice / (1 - transactionCostPct);
    const netPerShare = execPrice * (1 - transactionCostPct);
    trades.push({ type, date, price: execPrice, pnlPct: (netPerShare / costPerShare - 1) * 100 });
    cash += proceeds;
    costsPaid += fee;
    shares -= quantity;
    trip.proceeds += proceeds;
    if (shares === 0) {
      const { entryDate, cost, proceeds: total } = trip;
      roundTrips.push({
        entryDate, exitDate: date, cost, proceeds: total, returnPct: ((total - cost) / cost) * 100,
      });
      entryPrice = null;
      trip = null;
    }
  };

  points.forEach((row, index) => {
    // A gap in the feed: nothing trades, and the account keeps its last value so
    // a bad data bar cannot fabricate a crash in the equity curve.
    if (!hasClose(row)) {
      portfolio.push({ date: row.date, value });
      return;
    }
    const closePrice = getClose(row);
    const { open, high, low } = barRange(row);
    const stopPrice = () => (stopLossPct == null ? 0 : entryPrice * (1 - stopLossPct));
    const targetPrice = () => (takeProfitPct == null ? Infinity : entryPrice * (1 + takeProfitPct));

    // A holding that opens beyond its stop or target is sold at that open.
    if (shares > 0 && open != null) {
      if (open <= stopPrice()) sell('stop', row.date, open, 1);
      else if (open >= targetPrice()) sell('target', row.date, open, 1, 0);
    }

    // A signal derived from bar i can only be acted on at the next bar. Prefer
    // its open because that is the first executable price after a close-based
    // signal; histories without opens fall back to that bar's close.
    const signal = pendingSignal?.signal ?? 'hold';
    pendingSignal = signals[index];
    const openPrice = Number(row.open);
    const execPrice = Number.isFinite(openPrice) && openPrice > 0 ? openPrice : closePrice;
    if (signal.startsWith('buy')) buy(row.date, execPrice, signalWeight(signal));
    else if (signal.startsWith('sell') && shares > 0) sell('sell', row.date, execPrice, signalWeight(signal));

    // Later in the bar the order of the high and the low is unknown, so the stop counts
    // first. The target is a limit order: it fills at its price, with no slippage.
    // With only a close known, high and low are that close and so is the fill.
    if (shares > 0) {
      if (low <= stopPrice()) sell('stop', row.date, Math.min(stopPrice(), high), 1);
      else if (high >= targetPrice()) sell('target', row.date, Math.max(targetPrice(), low), 1, 0);
    }

    value = cash + shares * closePrice;
    portfolio.push({ date: row.date, value });
  });

  return { portfolio, trades, costsPaid, roundTrips };
}

export function runBuyAndHoldSimulationDetailed(points, initialCapital, options = {}) {
  const { transactionCostPct = 0.001, slippagePct = 0.0005 } = options;
  const portfolio = [];
  const trades = [];
  let shares = 0;
  let costsPaid = 0;
  let value = initialCapital;

  points.forEach((row) => {
    if (hasClose(row)) {
      const close = getClose(row);
      if (shares === 0) {
        const open = Number(row.open);
        const execPrice = (Number.isFinite(open) && open > 0 ? open : close) * (1 + slippagePct);
        costsPaid = initialCapital * transactionCostPct;
        shares = (initialCapital - costsPaid) / execPrice;
        trades.push({ type: 'buy', date: row.date, price: execPrice });
      }
      value = shares * close;
    }
    portfolio.push({ date: row.date, value });
  });

  return { portfolio, trades, costsPaid };
}

export function runTradingSimulation(points, signals, initialCapital, options = {}) {
  return runTradingSimulationDetailed(points, signals, initialCapital, options).portfolio;
}
