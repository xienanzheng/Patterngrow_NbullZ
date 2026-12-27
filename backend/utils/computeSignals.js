import {
  backtestStrategy,
  ensembleMeasurements,
  ensembleVotes,
  hasClose,
  MIN_MODEL_BARS,
  NO_MEASUREMENTS,
  normalizeEnsembleWeights,
  POSITION_SIZING,
  roundEnsembleScore,
  runTradingSimulationDetailed,
  sessionDate,
  side,
  STRATEGIES,
  CONVICTION_THRESHOLDS,
  ENSEMBLE_SCORE_PRECISION,
} from './backtesting.js';
import { calculateStochasticOscillator, calculateVWAP } from './indicators.js';
import { directionalForecast } from './classifier.js';
import { FORECAST_MODEL, MIN_FORECAST_DAYS, predictFuturePrices } from './predictions.js';
import { fetchQuote, fetchYahooHistory, priorAverageVolume } from './marketData.js';
import { buildMarketResearch } from './marketResearch.js';
import { limitHistory } from './researchService.js';
import { finishedSessions } from './tradingDays.js';
import { within } from './within.js';

// The score, forecasts and direction model always read this history, whatever the chart shows,
// so a stock has one score on every page, in alerts and in the daily summary.
export const MODEL_BASIS = { range: '1y', interval: '1d' };

// A qualitative state only flips after the indicator confirms it for the
// `n` most recent consecutive sessions — one noisy bar (or a data gap)
// can't rewrite the narrative.
export function confirmedState(series, predicate, n = 2) {
  const tail = series.slice(-n);
  return tail.length === n && tail.every((v) => v != null && predicate(v));
}

export function computeConvictionScore(history, customWeights) {
  const validCloses = history.filter(hasClose).length;
  const weights = normalizeEnsembleWeights(customWeights);
  const metadata = {
    normalizedWeights: weights,
    scorePrecision: ENSEMBLE_SCORE_PRECISION,
    calculationVersion: 'ensemble-conviction.v4',
    previousDecisionsUsed: false,
    inputs: { barCount: history.length, validCloseCount: validCloses, requiredCloseCount: MIN_MODEL_BARS },
  };
  if (validCloses < MIN_MODEL_BARS) {
    const zeroVotes = Object.fromEntries(Object.keys(weights).map((key) => [key, 0]));
    return {
      score: 0,
      rawScore: 0,
      label: 'Not enough history',
      votes: zeroVotes,
      contributions: { ...zeroVotes },
      insufficientData: true,
      ...metadata,
      measurements: { ...NO_MEASUREMENTS },
    };
  }
  const measurements = ensembleMeasurements(history).at(-1);
  const votes = ensembleVotes(measurements);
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
    measurements,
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

// The change of the latest bar from the one before; unknown when either has no price.
function calculateMomentumSnapshot(history) {
  const [previous, latest] = history.slice(-2);
  if (!hasClose(previous) || !hasClose(latest)) return null;
  const change = latest.close - previous.close;
  return { change, changePercent: (change / previous.close) * 100 };
}

const trendConfirmed = (measurements) => confirmedState(measurements.map((bar) => bar.adx14), (v) => v >= 25);

/** The latest reading of every indicator. `rows` have a price; `measurements` are the score's readings on them. */
function buildIndicatorSnapshots(rows, measurements, interval) {
  const latest = measurements.at(-1);
  const isIntraday = /^\d+[mh]$/.test(interval);
  return {
    sma: latest.sma20,
    rsi: latest.rsi14,
    macd: { macd: latest.macd, signal: latest.macdSignal, divergence: latest.macdDivergence },
    bollinger: { upper: latest.bollingerUpper, lower: latest.bollingerLower, middle: latest.sma20 },
    stochastic: {
      percentK: latest.stochasticK14,
      percentD: calculateStochasticOscillator(rows).percentD.at(-1),
    },
    // Starts again with each exchange day on intraday bars; otherwise a 14-bar rolling average.
    vwap: calculateVWAP(rows, isIntraday ? rows.map(sessionDate) : null).at(-1),
    adx: {
      adx: latest.adx14, plusDI: latest.plusDI, minusDI: latest.minusDI, confirmed: trendConfirmed(measurements),
    },
  };
}

// Two decimals, and three significant digits below 1, so that a small value is not printed as 0.00.
const formatNumber = (value) => value.toFixed(value ? Math.max(2, 2 - Math.floor(Math.log10(Math.abs(value)))) : 2);

/** A price with its unit. */
export function priceText(value, currency) {
  // A code, not a symbol, for all but the US dollar: 'GBp' is pence and has no symbol of its own.
  const unit = currency === 'USD' ? '$' : currency ? `${currency} ` : '';
  return `${unit}${formatNumber(value)}`;
}

/** A forecast in words. Its middle is only the last price, so it is never named. */
export function rangeText(forecast, currency) {
  if (!forecast.length) return 'Forecast: not enough history';
  const { lower, upper } = forecast.at(-1);
  return `80% range in ${forecast.length} trading ${forecast.length === 1 ? 'day' : 'days'}: ${priceText(lower, currency)} to ${priceText(upper, currency)}`;
}

const formatScore = (score) => {
  const rounded = Number(score.toFixed(2));
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}`;
};

const BAR_NAMES = { '1d': 'session', '1wk': 'weekly bar', '1mo': 'monthly bar' };
const barName = (interval) => BAR_NAMES[interval] ?? `${interval.replace('m', '-minute').replace('h', '-hour')} bar`;

/**
 * Says what was measured, in the order of the cards. `measurements` are the score's readings on each bar of the
 * chart; `signalSummary` is null when the chosen indicator has no strategy. A missing reading has no sentence; a
 * missing forecast or score says why.
 */
export function buildTechnicalSummary({
  measurements, interval, momentum, signalSummary, forecast, currency, conviction,
}) {
  const parts = [];
  const bar = barName(interval);
  const { close, rsi14, rsiSmoothed3, macd, macdSignal, macdDivergence, bollingerUpper, bollingerLower, adx14, plusDI, minusDI } = measurements.at(-1);

  if (momentum) {
    const size = Math.abs(momentum.changePercent).toFixed(2);
    parts.push(size === '0.00'
      ? `Price is level with the previous ${bar}.`
      : `Price is ${momentum.changePercent > 0 ? 'up' : 'down'} ${size}% from the previous ${bar}.`);
  }

  if (rsi14 != null) {
    const smoothed = measurements.map((row) => row.rsiSmoothed3);
    const values = `(3-bar average ${formatNumber(rsiSmoothed3)}, latest ${formatNumber(rsi14)})`;
    if (confirmedState(smoothed, (v) => v >= 70)) parts.push(`RSI has been at 70 or more for at least two ${bar}s ${values}.`);
    else if (confirmedState(smoothed, (v) => v <= 30)) parts.push(`RSI has been at 30 or less for at least two ${bar}s ${values}.`);
    else parts.push(`RSI has not held at 70 or more, or 30 or less, for two ${bar}s ${values}.`);
  }

  if (macdDivergence != null) {
    const position = side(macd, macdSignal, close ?? 0);
    parts.push(position === 0
      ? 'MACD is level with its signal line.'
      : `MACD is ${position > 0 ? 'above' : 'below'} its signal line (histogram ${formatNumber(macdDivergence)}).`);
  }

  if (adx14 != null) {
    parts.push(trendConfirmed(measurements)
      ? `ADX has been at 25 or more for at least two ${bar}s (now ${formatNumber(adx14)}), a confirmed trend.`
      : `ADX is ${formatNumber(adx14)}; a trend is confirmed at 25 or more for two ${bar}s.`);
    const stronger = side(plusDI, minusDI, 100);
    parts.push(`${stronger === 0
      ? 'Upward and downward movement are equal'
      : `${stronger > 0 ? 'Upward' : 'Downward'} movement is the stronger`} (+DI ${formatNumber(plusDI)}, −DI ${formatNumber(minusDI)}).`);
  }

  if (close != null && bollingerUpper != null) {
    if (close > bollingerUpper) parts.push(`Price is above its upper Bollinger band (${formatNumber(bollingerUpper)}).`);
    else if (close < bollingerLower) parts.push(`Price is below its lower Bollinger band (${formatNumber(bollingerLower)}).`);
    else parts.push(`Price is inside its Bollinger bands (${formatNumber(bollingerLower)} to ${formatNumber(bollingerUpper)}).`);
  }

  if (signalSummary) parts.push(`Past signals on this chart: ${signalSummary.buy} buy, ${signalSummary.sell} sell.`);

  parts.push(`${rangeText(forecast, currency)}.`);

  parts.push(conviction.insufficientData
    ? 'Signal score: not enough history.'
    : `Signal score: ${formatScore(conviction.score)} (${conviction.label}).`);

  return parts.join(' ');
}

async function loadResearch(symbol, range, interval) {
  let history;
  try {
    history = limitHistory(await fetchYahooHistory(symbol, range, interval));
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

// Finished days in `modelBasis.recentCloses`: more than any second opinion still shown is old, also for crypto,
// which has a bar every day.
const RECENT_CLOSES = 15;

const modelBars = (research) => research.series.filter((bar) => bar.close != null);

/** The daily bars behind every score, alert and forecast: one year, only days that have a price. */
export async function loadModelHistory(symbol) {
  return modelBars(await loadResearch(symbol, MODEL_BASIS.range, MODEL_BASIS.interval));
}

// Bars from before the chart, so that the averages have settled by the first one shown.
const WARMUP_BARS = 60;
// How long a finished answer still waits for them.
const WARMUP_WAIT_MS = 2_000;
const LONGER_RANGE = { '1d': '5d', '5d': '1mo', '1mo': '6mo', '3mo': '1y', '6mo': '1y', '1y': '2y', '2y': '5y', '5y': '10y' };

async function loadWarmup(symbol, { range, interval, chart, basis }) {
  try {
    // A daily chart of less than a year has them in the year the score reads.
    const inBasis = interval === MODEL_BASIS.interval && ['1d', '5d', '1mo', '3mo', '6mo'].includes(range);
    const longer = LONGER_RANGE[range];
    if (!longer) return []; // `max` has no longer range
    const { series } = await (inBasis ? basis : loadResearch(symbol, longer, interval));
    const [first] = (await chart).series;
    return modelBars({ series }).filter((bar) => bar.source === first.source && bar.date < first.date).slice(-WARMUP_BARS);
  } catch {
    return []; // the chart stands without them; its indicators start later
  }
}

export async function computeSignals(symbol, options = {}) {
  const {
    range = '1y',
    interval = '1d',
    indicator = 'sma',
    forecastHorizon = 60,
    initialCapital = 10000,
    weights = null,
  } = options;

  const chartLoad = loadResearch(symbol, range, interval);
  const chartIsBasis = range === MODEL_BASIS.range && interval === MODEL_BASIS.interval;
  const basisLoad = chartIsBasis ? chartLoad : loadResearch(symbol, MODEL_BASIS.range, MODEL_BASIS.interval);
  const warmupLoad = loadWarmup(symbol, { range, interval, chart: chartLoad, basis: basisLoad });
  const [research, basis] = await Promise.all([chartLoad, basisLoad]);
  const history = research.series;
  const modelHistory = modelBars(basis);
  const lastModelBar = modelHistory.at(-1);
  const finishedBars = finishedSessions(modelHistory);

  let quote = null;
  try {
    quote = await fetchQuote(symbol);
  } catch (error) {
    quote = null;
  }

  if (!quote) {
    // Daily bars, so the change is against yesterday's close even on an intraday chart, and
    // unknown when yesterday has none.
    const latestIndex = basis.series.findLastIndex(hasClose);
    const latest = basis.series[latestIndex];
    const previous = basis.series[latestIndex - 1];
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
      averageDailyVolume10Day: priorAverageVolume(modelHistory, 10),
    };
  }

  const warmup = await within(WARMUP_WAIT_MS, warmupLoad, []);
  const allBars = [...warmup, ...history];
  const allSignals = backtestStrategy(allBars, indicator, { weights }).signals;
  const signals = allSignals.slice(warmup.length);
  const hasStrategy = STRATEGIES.includes(indicator);
  const { portfolio: simulation, trades, costsPaid } = hasStrategy
    ? runTradingSimulationDetailed(history, signals, initialCapital, { priorSignal: allSignals[warmup.length - 1] })
    : { portfolio: [], trades: null, costsPaid: null };
  const prediction = predictFuturePrices(modelHistory, forecastHorizon);

  const summary = summariseSignals(signals);
  const finalValue = simulation.at(-1)?.value ?? null;
  const totalReturn =
    finalValue != null
      ? ((finalValue - initialCapital) / initialCapital) * 100
      : null;

  const pricedBars = allBars.filter(hasClose);
  const measurements = ensembleMeasurements(pricedBars);
  const indicatorSnapshots = buildIndicatorSnapshots(pricedBars, measurements, interval);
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
    measurements,
    interval,
    momentum,
    signalSummary: hasStrategy ? summary : null,
    forecast: prediction,
    currency: research.metadata.currency,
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
    warmup,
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
      trades: trades?.length ?? null,
      costsPaid,
      sizing: hasStrategy ? POSITION_SIZING : null,
    },
    modelBasis: {
      ...MODEL_BASIS,
      bars: modelHistory.length,
      asOf: lastModelBar.date,
      priceDate: sessionDate(lastModelBar),
      lastClose: lastModelBar.close,
      source: lastModelBar.source,
      quality: basis.quality.status,
      // Restated after a split, unlike a saved forecast: the page finds the split by comparing the two.
      recentCloses: finishedBars.slice(-RECENT_CLOSES).map((bar) => ({ date: sessionDate(bar), close: bar.close })),
    },
    forecastModel: FORECAST_MODEL,
    forecast: prediction,
    // Says why when the forecast is empty: finished days with a price, against how many it needs.
    forecastInputs: { validCloseCount: finishedBars.length, requiredCloseCount: MIN_FORECAST_DAYS },
    priceTargets,
    conviction,
    directional,
    technicalSummary,
    dataSource,
    research,
  };
}
