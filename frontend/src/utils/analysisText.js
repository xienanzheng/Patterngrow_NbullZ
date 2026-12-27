// Turns the server's figures into plain sentences for the dashboard cards.
import { barTime, formatBarTime } from './chartData.js';
import { DEFAULT_WEIGHTS, STRATEGIES } from './dashboardState.js';
import { formatDay, formatNumber, formatPrice, formatShare, NO_VALUE } from './format.js';
import { researchSessionDate } from './researchWorkspace.js';
import { SECOND_OPINION_MODEL } from './secondOpinion.js';

// ---------------------------------------------------------------------------
// Signal score
// ---------------------------------------------------------------------------

const side = (difference) => (Math.abs(difference) < 1e-9 ? 0 : Math.sign(difference));

const tenths = (value) => formatNumber(value, 1, { fixed: true });

function level(value, low, high) {
  if (value < low) return `low at ${tenths(value)} (under ${low})`;
  if (value > high) return `high at ${tenths(value)} (over ${high})`;
  return `mid-range at ${tenths(value)} (${low} to ${high})`;
}

const compared = (difference, name) => `${{ 1: 'above', 0: 'level with', [-1]: 'below' }[side(difference)]} ${name}`;

// Each returns null when the score had no measurement to use.
const REASONS = {
  sma: ({ close, sma20 }) => (close == null || sma20 == null ? null : `Price is ${compared(close / sma20 - 1, 'its 20-day average')}`),
  rsi: ({ rsiSmoothed3 }) => (rsiSmoothed3 == null ? null : `RSI (3-day average) is ${level(rsiSmoothed3, 30, 70)}`),
  macd: ({ macdDivergence }) => (macdDivergence == null ? null : `MACD is ${compared(macdDivergence, 'its signal line')}`),
  bollinger: ({ close, bollingerLower, bollingerUpper }) => {
    if (close == null || bollingerLower == null || bollingerUpper == null) return null;
    if (close < bollingerLower) return 'Price is below its lower Bollinger band';
    return close > bollingerUpper ? 'Price is above its upper Bollinger band' : 'Price is inside its Bollinger bands';
  },
  stochastic: ({ stochasticK14 }) => (stochasticK14 == null ? null : `Stochastic is ${level(stochasticK14, 20, 80)}`),
  adx: ({ adx14, plusDI, minusDI }) => {
    if (adx14 == null) return null;
    if (adx14 < 25) return `No strong trend (ADX ${tenths(adx14)}, under 25)`;
    const way = { 1: 'Strong trend upward', 0: 'Strong trend without a direction', [-1]: 'Strong trend downward' }[side((plusDI ?? 0) - (minusDI ?? 0))];
    return `${way} (ADX ${tenths(adx14)})`;
  },
};

export const SCORE_PARTS = {
  sma: 'Moving average', rsi: 'RSI', macd: 'MACD', bollinger: 'Bollinger bands', stochastic: 'Stochastic', adx: 'ADX',
};

/** "Not enough history for a score. It needs 34 daily prices and this stock has 12." `inputs` are those of the score. */
export function notEnoughHistory(what, { validCloseCount: count, requiredCloseCount: needed } = {}) {
  return `Not enough history for ${what}.${needed == null ? '' : ` It needs ${needed} daily prices${count == null ? '' : ` and this stock has ${count}`}.`}`;
}

/** The six parts of the score by what each did to it, or `missing`: why there is no score. */
export function scoreView(conviction) {
  if (!conviction) return { missing: 'The score is not available.' };
  if (conviction.insufficientData) return { missing: notEnoughHistory('a score', conviction.inputs) };
  const parts = Object.keys(SCORE_PARTS).map((key) => ({
    key,
    text: REASONS[key](conviction.measurements ?? {}) ?? `${SCORE_PARTS[key]} is not available`,
    amount: conviction.contributions?.[key] ?? 0,
  }));
  return {
    up: parts.filter((part) => part.amount > 0),
    down: parts.filter((part) => part.amount < 0),
    neutral: parts.filter((part) => !part.amount),
  };
}

/** Whether the score was made with weights the reader chose. The watchlist, alerts and daily summary use the standard ones. */
export function hasOwnWeights({ normalizedWeights } = {}) {
  return Boolean(normalizedWeights) && Object.entries(DEFAULT_WEIGHTS)
    .some(([key, weight]) => Math.abs((normalizedWeights[key] ?? 0) - weight / 100) > 1e-9);
}

// ---------------------------------------------------------------------------
// Direction and track record
// ---------------------------------------------------------------------------

// What always giving the same answer would have scored, given the share of rises.
export const simpleGuess = (upShare) => ({ word: upShare >= 0.5 ? 'up' : 'down', share: Math.max(upShare, 1 - upShare) });

/** What the up/down model says and how it did on days it had not seen. Null when it could not be trained. */
export function directionView(directional) {
  if (directional?.probUp == null) return null;
  const { probUp, accuracy, testSamples, baselineUpShare, horizon } = directional;
  const guess = simpleGuess(baselineUpShare);
  return {
    chance: `${formatShare(probUp)} chance of a rise in the next ${horizon} trading days.`,
    record: `On this stock it was right on ${formatShare(accuracy)} of ${testSamples} past days it had not seen. Always guessing "${guess.word}" was right on ${formatShare(guess.share)}.`,
  };
}

const MODEL_NAMES = {
  steady: 'Last price kept (used now)',
  [SECOND_OPINION_MODEL]: 'TimesFM (second opinion)',
  drift: 'One-year trend (old method)',
  ar: 'Autoregression (old method)',
  montecarlo: 'Monte Carlo (old method)',
  holt: 'Holt smoothing (old method)',
  simple: 'Simple trend (old method)',
  arima: 'ARIMA-style (old method)',
  prophet: 'Prophet-style (old method)',
};

/** The name of a forecast in the record, also of the ones the site no longer makes. */
export const modelName = (id) => MODEL_NAMES[id] ?? id ?? NO_VALUE;

/** The forecast and direction cells of one row of the record. A forecast that equals the last price gave only a range. */
export function recordCells({ base, lastClose, directionHit }, currency) {
  if (base === lastClose) return { forecast: 'Range only', direction: 'No direction call' };
  return { forecast: formatPrice(base, currency), direction: directionHit == null ? NO_VALUE : directionHit ? 'Right' : 'Wrong' };
}

// Fewer than this many graded forecasts say little about a model.
const FEW_FORECASTS = 20;

/** How earlier forecasts of one model turned out, from the rows of /accountability. `unavailable` when it could not be read. */
export function trackRecord(answer, model) {
  if (!answer || answer.note) {
    return { rows: [], graded: 0, few: true, unavailable: true, text: 'The record of earlier forecasts is not available right now.' };
  }
  const rows = (answer.rows ?? []).filter((row) => row.model === model);
  if (!rows.length) return { rows, graded: 0, few: true, text: 'No earlier forecast of this kind has reached its date yet.' };

  const ranged = rows.filter((row) => row.inBand != null);
  const directed = rows.filter((row) => row.directionHit != null);
  const inRange = ranged.filter((row) => row.inBand).length;
  const directionHits = directed.filter((row) => row.directionHit).length;
  const rises = directed.filter((row) => row.actual > row.lastClose).length;
  const guess = simpleGuess(rises / directed.length);
  const share = (count, all) => (all.length === 1 ? '' : ` in ${count} of ${all.length}`);
  const only = (all, hit) => (all.length === 1 && !hit ? 'not ' : '');

  return {
    rows,
    graded: rows.length,
    inRange,
    rangeGraded: ranged.length,
    directionHits,
    directionGraded: directed.length,
    few: rows.length < FEW_FORECASTS,
    text: [
      rows.length === 1 ? '1 earlier forecast has reached its date.' : `${rows.length} earlier forecasts have reached their date.`,
      ranged.length ? `The price ended ${only(ranged, inRange) ? 'outside' : 'inside'} the 80% range${share(inRange, ranged)}.` : '',
      directed.length ? `The direction was ${only(directed, directionHits)}right${share(directionHits, directed)}${
        directed.length === 1 ? '' : `; always guessing "${guess.word}" was right in ${Math.round(guess.share * directed.length)} of ${directed.length}`}.` : '',
    ].filter(Boolean).join(' '),
  };
}

// ---------------------------------------------------------------------------
// Volume and risk
// ---------------------------------------------------------------------------

export const NO_PRICE = 'Some of the prices are missing.';

/** Why a figure worked out from the bars on the chart is blank: too few of them, or else `gap`. Null when it is not blank. */
export function whyBlank(value, { needs, has, unit, gap }) {
  if (Number.isFinite(value)) return null;
  return has < needs ? `Needs ${needs} ${unit}s.` : gap;
}

// ---------------------------------------------------------------------------
// Simulated trading
// ---------------------------------------------------------------------------

export const strategyOf = (id) => STRATEGIES.find((strategy) => strategy.value === id) ?? null;

/** The dashboard's simulated trading, or null when the answer holds none that can be named. */
export function simulationView(payload) {
  const strategy = strategyOf(payload?.indicator);
  if (!strategy || !payload.simulation?.length) return null;
  const { history = [], warmup, simulationSummary: summary = {} } = payload;
  const available = history.length + (warmup?.length ?? 0);
  const day = (row) => formatDay(researchSessionDate(row) ?? row?.date);
  return {
    title: `${payload.symbol}, ${strategy.label}, ${day(history[0])} to ${day(history.at(-1))}`,
    strategy,
    capital: summary.initialCapital ?? null,
    finalValue: summary.finalValue ?? null,
    totalReturn: summary.totalReturn ?? null,
    trades: summary.trades ?? null,
    costsPaid: summary.costsPaid ?? null,
    missing: available < strategy.bars
      ? `Not enough history. This strategy needs at least ${strategy.bars} bars and there are ${available}.`
      : summary.trades === 0 ? 'This strategy made no trade in this period.' : null,
  };
}

// ---------------------------------------------------------------------------
// Where the figures come from
// ---------------------------------------------------------------------------

const RECORDING = {
  saved: 'This forecast is saved, so it can be checked when its date comes.',
  sign_in_required: 'Sign in to have forecasts saved and checked when their date comes.',
  auth_unavailable: 'Your sign-in could not be checked, so this forecast was not saved.',
  not_eligible: 'This forecast was not saved, because its year of daily prices is incomplete or came from the backup source.',
  not_configured: 'Forecasts are not saved on this server.',
  failed: 'This forecast could not be saved.',
};

/** Whether the server kept this forecast for later checking, and why not. Null when there is no forecast. */
export function recordingText({ forecast, recording }) {
  if (!forecast?.length) return null;
  return RECORDING[recording?.forecast?.status] ?? 'It is not known whether this forecast was saved.';
}

const SOURCES = { yahoo: 'Yahoo Finance', twelvedata: 'Twelve Data', google: 'Google Finance' };

/** One line on the source of the prices and the time of the last bar. */
export function pricesFrom({ dataSource, history, interval } = {}) {
  const last = history?.findLast((row) => row.close != null);
  if (!last) return '';
  const time = formatBarTime(barTime(last, interval), { interval, timeZone: last.exchangeTimezone });
  return `Prices from ${SOURCES[dataSource] ?? 'an unnamed source'}. Last bar: ${time}.`;
}

/** The exchange day of the last daily price behind the score and the forecast. */
export function modelDay({ modelBasis, history } = {}) {
  if (modelBasis?.priceDate) return modelBasis.priceDate;
  const { exchangeTimezone, datePrecision } = history?.at(-1) ?? {};
  return researchSessionDate({ date: modelBasis?.asOf, exchangeTimezone, datePrecision }) ?? modelBasis?.asOf ?? null;
}

/** The company's name from the list of companies or from the prices, when it is more than the ticker again. */
export function companyName(payload) {
  return [payload?.metadata?.name, payload?.research?.metadata?.name].find((name) => name && name !== payload.symbol) ?? null;
}
