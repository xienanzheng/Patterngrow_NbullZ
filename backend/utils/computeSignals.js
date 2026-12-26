import {
  backtestStrategy,
  normalizeEnsembleWeights,
  roundEnsembleScore,
  runTradingSimulationDetailed,
  CONVICTION_THRESHOLDS,
  ENSEMBLE_SCORE_PRECISION,
} from './backtesting.js';
import {
  calculateADX,
  calculateBollingerBands,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateStochasticOscillator,
  calculateVWAP,
  ema,
} from './indicators.js';
import { directionalForecast } from './classifier.js';
import { predictFuturePrices, resolveForecastModel } from './predictions.js';
import { fetchQuote, fetchYahooHistory } from './marketData.js';
import { buildMarketResearch } from './marketResearch.js';

// The score, forecasts and direction model always read this history, whatever the chart shows,
// so a stock has one score on every page, in alerts and in the daily summary.
export const MODEL_BASIS = { range: '1y', interval: '1d' };
// Fewer daily closes than this is not enough to score or forecast a stock.
const MIN_MODEL_BARS = 30;

// A qualitative state only flips after the indicator confirms it for the
// `n` most recent consecutive sessions — one noisy bar (or a data gap)
// can't rewrite the narrative.
export function confirmedState(series, predicate, n = 2) {
  const tail = series.slice(-n);
  return tail.length === n && tail.every((v) => v != null && predicate(v));
}

const finiteMeasurement = (value) => Number.isFinite(value) ? value : null;
const CONVICTION_MEASUREMENT_KEYS = [
  'close', 'sma20', 'rsi14', 'rsiSmoothed3', 'macd', 'macdSignal', 'macdDivergence',
  'bollingerUpper', 'bollingerLower', 'stochasticK14', 'adx14', 'plusDI', 'minusDI',
];

export function computeConvictionScore(history, customWeights) {
  // Indicator warm-up needs real history; EMA-based votes on a handful of
  // bars would produce confident garbage.
  const validCloses = history.filter((r) => Number.isFinite(Number(r.close)) && Number(r.close) > 0).length;
  const weights = normalizeEnsembleWeights(customWeights);
  const metadata = {
    normalizedWeights: weights,
    scorePrecision: ENSEMBLE_SCORE_PRECISION,
    calculationVersion: 'ensemble-conviction.v3',
    previousDecisionsUsed: false,
    inputs: { barCount: history.length, validCloseCount: validCloses },
  };
  if (validCloses < MIN_MODEL_BARS) {
    const zeroVotes = Object.fromEntries(Object.keys(weights).map((key) => [key, 0]));
    return {
      score: 0,
      rawScore: 0,
      label: 'Neutral',
      votes: zeroVotes,
      contributions: { ...zeroVotes },
      insufficientData: true,
      ...metadata,
      measurements: Object.fromEntries(CONVICTION_MEASUREMENT_KEYS.map((key) => [key, null])),
    };
  }
  const close = Number(history.at(-1)?.close);
  const sma = calculateSMA(history).at(-1);
  const rsi = calculateRSI(history);
  const rsiSmoothed = ema(rsi, 3).at(-1);
  const { macd, signal } = calculateMACD(history);
  const macdDiv = macd.at(-1) != null && signal.at(-1) != null ? macd.at(-1) - signal.at(-1) : null;
  const bands = calculateBollingerBands(history);
  const { percentK } = calculateStochasticOscillator(history);
  const { adx, plusDI, minusDI } = calculateADX(history);
  const k = percentK.at(-1);

  const validClose = Number.isFinite(close) && close > 0;
  const votes = {
    sma: sma != null && validClose ? (close > sma ? 1 : -1) : 0,
    rsi: rsiSmoothed == null ? 0 : rsiSmoothed < 30 ? 1 : rsiSmoothed > 70 ? -1 : 0,
    macd: macdDiv == null || macdDiv === 0 ? 0 : macdDiv > 0 ? 1 : -1,
    bollinger: bands.upper.at(-1) == null || !validClose ? 0
      : close < bands.lower.at(-1) ? 1 : close > bands.upper.at(-1) ? -1 : 0,
    stochastic: k == null ? 0 : k < 20 ? 1 : k > 80 ? -1 : 0,
    adx: adx.at(-1) == null || adx.at(-1) < 25 ? 0
      : (plusDI.at(-1) ?? 0) > (minusDI.at(-1) ?? 0) ? 1 : -1,
  };
  const contributions = Object.fromEntries(Object.entries(votes).map(([key, vote]) => [key, weights[key] * vote]));
  const rawScore = Object.values(contributions).reduce((sum, contribution) => sum + contribution, 0);
  const score = roundEnsembleScore(rawScore);
  const { STRONG_BUY, MEDIUM_BUY, BUY, NEUTRAL_LOW, SELL, MEDIUM_SELL } = CONVICTION_THRESHOLDS;
  const label = score >= STRONG_BUY  ? 'Strong Buy'
    : score >= MEDIUM_BUY  ? 'Medium Buy'
    : score >= BUY         ? 'Buy'
    : score >= NEUTRAL_LOW ? 'Neutral'
    : score > SELL         ? 'Sell'
    : score > MEDIUM_SELL  ? 'Medium Sell'
    : 'Strong Sell';
  return {
    score,
    rawScore,
    label,
    votes,
    contributions,
    ...metadata,
    measurements: {
      close: validClose ? close : null,
      sma20: finiteMeasurement(sma),
      rsi14: finiteMeasurement(rsi.at(-1)),
      rsiSmoothed3: finiteMeasurement(rsiSmoothed),
      macd: finiteMeasurement(macd.at(-1)),
      macdSignal: finiteMeasurement(signal.at(-1)),
      macdDivergence: finiteMeasurement(macdDiv),
      bollingerUpper: finiteMeasurement(bands.upper.at(-1)),
      bollingerLower: finiteMeasurement(bands.lower.at(-1)),
      stochasticK14: finiteMeasurement(k),
      adx14: finiteMeasurement(adx.at(-1)),
      plusDI: finiteMeasurement(plusDI.at(-1)),
      minusDI: finiteMeasurement(minusDI.at(-1)),
    },
  };
}

function summariseSignals(signals) {
  return signals.reduce(
    (acc, entry) => {
      if (entry.numericSignal > 0) acc.buy += 1;
      if (entry.numericSignal < 0) acc.sell += 1;
      return acc;
    },
    { buy: 0, sell: 0 },
  );
}

function calculateMomentumSnapshot(history) {
  if (!history.length) return null;
  const closes = history.map((row) => Number(row.close) || 0);
  if (closes.length < 2) return null;
  const latest = closes.at(-1);
  const previous = closes.at(-2);
  if (!Number.isFinite(latest) || !Number.isFinite(previous)) return null;
  return {
    change: latest - previous,
    changePercent: previous ? ((latest - previous) / previous) * 100 : null,
  };
}

function buildIndicatorSnapshots(history) {
  return {
    sma: calculateSMA(history).at(-1) ?? null,
    rsi: calculateRSI(history).at(-1) ?? null,
    macd: (() => {
      const { macd, signal } = calculateMACD(history);
      return {
        macd: macd.at(-1) ?? null,
        signal: signal.at(-1) ?? null,
        divergence:
          macd.at(-1) != null && signal.at(-1) != null
            ? (macd.at(-1) ?? 0) - (signal.at(-1) ?? 0)
            : null,
      };
    })(),
    bollinger: (() => {
      const bands = calculateBollingerBands(history);
      return {
        upper: bands.upper.at(-1) ?? null,
        lower: bands.lower.at(-1) ?? null,
        middle: bands.middle.at(-1) ?? null,
      };
    })(),
    stochastic: (() => {
      const { percentK, percentD } = calculateStochasticOscillator(history);
      return {
        percentK: percentK.at(-1) ?? null,
        percentD: percentD.at(-1) ?? null,
      };
    })(),
    vwap: calculateVWAP(history).at(-1) ?? null,
    adx: (() => {
      const { adx, plusDI, minusDI } = calculateADX(history);
      return {
        adx: adx.at(-1) ?? null,
        plusDI: plusDI.at(-1) ?? null,
        minusDI: minusDI.at(-1) ?? null,
      };
    })(),
  };
}

function formatNumber(value, digits = 2) {
  if (value == null || Number.isNaN(value)) return null;
  return Number(value).toFixed(digits);
}

function buildTechnicalSummary({ history, indicatorSnapshots, momentum, signalSummary, priceTargets, conviction }) {
  const parts = [];

  if (momentum) {
    if (momentum.changePercent != null) {
      const direction = momentum.changePercent >= 0 ? 'up' : 'down';
      parts.push(`Price momentum is ${direction} ${Math.abs(momentum.changePercent).toFixed(2)}% on the latest bar.`);
    }
  }

  const rsi = indicatorSnapshots?.rsi;
  if (rsi != null) {
    const rsiSeries = ema(calculateRSI(history), 3);
    if (confirmedState(rsiSeries, (v) => v >= 70)) {
      parts.push(`RSI has held overbought for 2+ sessions (now ${formatNumber(rsi)}).`);
    } else if (confirmedState(rsiSeries, (v) => v <= 30)) {
      parts.push(`RSI has held oversold for 2+ sessions (now ${formatNumber(rsi)}).`);
    } else {
      parts.push(`RSI is neutral/unconfirmed at ${formatNumber(rsi)}.`);
    }
  }

  const macdDiv = indicatorSnapshots?.macd?.divergence;
  if (macdDiv != null) {
    const bias = macdDiv >= 0 ? 'bullish' : 'bearish';
    parts.push(`MACD divergence is ${formatNumber(macdDiv)} (${bias}).`);
  }

  const adxBlock = indicatorSnapshots?.adx;
  const adxValue = adxBlock?.adx ?? null;
  if (adxValue != null) {
    const adxSeries = calculateADX(history).adx;
    if (confirmedState(adxSeries, (v) => v >= 25)) {
      parts.push(`ADX ${formatNumber(adxValue)} confirms a trending market (2+ sessions).`);
    } else {
      parts.push(`ADX ${formatNumber(adxValue)} — trend not yet confirmed.`);
    }
    if (adxBlock.plusDI != null && adxBlock.minusDI != null) {
      const dominance = adxBlock.plusDI > adxBlock.minusDI ? 'buyers' : 'sellers';
      parts.push(`Directional movement favours ${dominance} (+DI ${formatNumber(adxBlock.plusDI)} vs −DI ${formatNumber(adxBlock.minusDI)}).`);
    }
  }

  if (indicatorSnapshots?.bollinger?.upper && indicatorSnapshots?.bollinger?.lower) {
    parts.push('Bollinger bands are in play — watch for pierces of the envelope for mean-reversion setups.');
  }

  const netBias =
    (signalSummary?.buy ?? 0) === (signalSummary?.sell ?? 0)
      ? 'balanced'
      : (signalSummary?.buy ?? 0) > (signalSummary?.sell ?? 0)
        ? 'bullish'
        : 'bearish';
  parts.push(`Backtest bias: ${netBias} (${signalSummary?.buy ?? 0} buy vs ${signalSummary?.sell ?? 0} sell signals).`);

  if (priceTargets?.base != null) {
    parts.push(
      `Model targets (80% volatility band) → base ${priceTargets.base.toFixed(2)}, lower ${priceTargets.conservative?.toFixed(2)}, upper ${priceTargets.optimistic?.toFixed(2)}.`,
    );
  }

  parts.push(conviction.insufficientData
    ? 'Signal score: not enough history.'
    : `Signal score: ${conviction.score >= 0 ? '+' : ''}${formatNumber(conviction.score)} (${conviction.label}).`);

  return parts.join(' ');
}

async function loadResearch(symbol, range, interval) {
  let history;
  try {
    history = await fetchYahooHistory(symbol, range, interval);
  } catch (error) {
    if (error?.code === 'SYMBOL_NOT_FOUND') throw error;
    throw new Error('Market data is unavailable. Please try again later.');
  }
  if (!history.length || history.some((bar) => bar.source === 'synthetic')) {
    throw new Error('No verified historical data is available for this symbol.');
  }
  const research = buildMarketResearch(history, { interval });
  if (research.quality.status === 'unavailable') {
    throw new Error('Historical observations have no valid prices.');
  }
  return research;
}

const modelBars = (research) => research.series.filter((bar) => bar.close != null);

/** The daily bars behind every score, alert and forecast: one year, only days that have a price. */
export async function loadModelHistory(symbol) {
  return modelBars(await loadResearch(symbol, MODEL_BASIS.range, MODEL_BASIS.interval));
}

export async function computeSignals(symbol, options = {}) {
  const {
    range = '1y',
    interval = '1d',
    indicator = 'sma',
    forecastModel: requestedModel = 'drift',
    forecastHorizon = 60,
    initialCapital = 10000,
    weights = null,
  } = options;

  const forecastModel = resolveForecastModel(requestedModel);

  const chartLoad = loadResearch(symbol, range, interval);
  const chartIsBasis = range === MODEL_BASIS.range && interval === MODEL_BASIS.interval;
  const [research, modelHistory] = await Promise.all([
    chartLoad, chartIsBasis ? chartLoad.then(modelBars) : loadModelHistory(symbol),
  ]);
  const history = research.series;

  let quote = null;
  try {
    quote = await fetchQuote(symbol);
  } catch (error) {
    quote = null;
  }

  if (!quote) {
    // Daily bars, so the change is against yesterday's close even on an intraday chart.
    const latest = modelHistory.at(-1);
    const previous = modelHistory.at(-2);
    const dailyVolumes = modelHistory.slice(-10).map((row) => row.volume).filter(Number.isFinite);
    quote = {
      symbol,
      source: latest?.source ?? 'unknown',
      currency: research.metadata.currency,
      asOf: latest?.date ?? null,
      asOfPrecision: latest?.datePrecision ?? null,
      partial: true,
      regularMarketPrice: latest?.close ?? null,
      regularMarketPreviousClose: previous?.close ?? null,
      regularMarketChangePercent:
        latest?.close && previous?.close ? ((latest.close - previous.close) / previous.close) * 100 : null,
      marketCap: null,
      averageDailyVolume10Day: dailyVolumes.length === 10 ? dailyVolumes.reduce((sum, value) => sum + value, 0) / 10 : null,
    };
  }

  const { signals } = backtestStrategy(history, indicator, { weights });
  const { portfolio: simulation, trades, costsPaid } = runTradingSimulationDetailed(
    history, signals, initialCapital, {},
  );
  const prediction = modelHistory.length < MIN_MODEL_BARS
    ? [] : predictFuturePrices(modelHistory, indicator, forecastModel, forecastHorizon);
  const forecastCloud = prediction.forecastCloud ?? null;
  const forecastVol = prediction.forecastVol ?? null;

  const summary = summariseSignals(signals);
  const finalValue = simulation.at(-1)?.value ?? null;
  const totalReturn =
    finalValue != null
      ? ((finalValue - initialCapital) / initialCapital) * 100
      : null;

  const indicatorSnapshotsRaw = buildIndicatorSnapshots(history);
  const adxBlock = indicatorSnapshotsRaw?.adx ?? { adx: null, plusDI: null, minusDI: null };
  const indicatorSnapshots = {
    ...indicatorSnapshotsRaw,
    adx: adxBlock,
  };
  const momentum = calculateMomentumSnapshot(history);
  const latestClose = history.at(-1)?.close ?? null;
  const priceTargets = prediction.length
    ? {
        optimistic: prediction.at(-1).upper,
        base: prediction.at(-1).value,
        conservative: prediction.at(-1).lower,
      }
    : null;
  const conviction = computeConvictionScore(modelHistory, weights);
  const directional = directionalForecast(modelHistory, { horizon: 5 });
  const technicalSummary = buildTechnicalSummary({
    history,
    indicatorSnapshots,
    momentum,
    signalSummary: summary,
    priceTargets,
    conviction,
  });

  const dataSource = history[0]?.source ?? 'unknown';

  return {
    symbol,
    generatedAt: new Date().toISOString(),
    range,
    interval,
    quote,
    latestClose,
    history,
    indicator,
    indicatorSnapshots,
    momentum,
    signals,
    signalSummary: summary,
    simulation,
    simulationSummary: {
      initialCapital,
      finalValue,
      totalReturn,
      trades: trades.length,
      costsPaid,
    },
    modelBasis: { ...MODEL_BASIS, bars: modelHistory.length, asOf: modelHistory.at(-1).date },
    forecastModel,
    forecast: prediction,
    forecastCloud: forecastCloud ?? null,
    forecastVol: forecastVol ?? null,
    priceTargets,
    conviction,
    directional,
    technicalSummary,
    dataSource,
    research,
  };
}
