import {
  calculateBollingerBands,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateStochasticOscillator,
  calculateVWAP,
} from '../lib/indicators.js';
import { formatChange, formatPrice, priceDecimals } from './format.js';
import { researchSessionDate } from './researchWorkspace.js';
import { SECOND_OPINION_NAME } from './secondOpinion.js';

// Chart times are the two kinds Lightweight Charts accepts: 'YYYY-MM-DD' for daily
// and longer bars, UTC seconds for intraday bars. One chart never mixes them.

const DAY = 86_400;

export const isIntraday = (interval) => /^\d+[mh]$/.test(interval ?? '');

const price = (value) => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isFinite(number) && number > 0 ? number : null; // no stock trades at 0
};

const hasPrice = (bar) => bar.close != null;

export function barTime(row, interval) {
  const milliseconds = Date.parse(row?.date);
  if (!Number.isFinite(milliseconds)) return null;
  if (isIntraday(interval)) return Math.floor(milliseconds / 1000);
  return researchSessionDate(row) ?? new Date(milliseconds).toISOString().slice(0, 10);
}

/**
 * One bar for each time, oldest first. A bar without a close keeps only its time. A missing open, high or
 * low is drawn from the other prices and named in `filled`, so that nothing states it as known.
 */
export function toBars(history, interval) {
  const bars = new Map();
  for (const row of history ?? []) {
    const time = barTime(row, interval);
    if (time == null) continue;
    const [open, high, low, close] = [row.open, row.high, row.low, row.close].map(price);
    if (close == null) {
      if (!bars.has(time)) bars.set(time, { time });
      continue;
    }
    const volume = row.volume === 0 ? 0 : price(row.volume);
    const known = [open, high, low, close].filter((value) => value != null);
    const bar = { time, open: open ?? close, high: Math.max(...known), low: Math.min(...known), close, volume };
    const filled = Object.entries({ open, high, low }).filter(([, value]) => value == null).map(([field]) => field);
    if (filled.length) bar.filled = filled;
    if (isIntraday(interval)) bar.session = barTime(row, '1d'); // the exchange day, where VWAP starts again
    bars.set(time, bar);
  }
  return [...bars.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}

/** A bar with the prices the provider gave, and `null` for one that was only filled in to draw it. */
const asGiven = ({ filled, ...bar }) => (filled ? { ...bar, ...Object.fromEntries(filled.map((field) => [field, null])) } : bar);

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

const PANE_HEIGHTS = { price: 340, volume: 90, rsi: 110, macd: 110, stochastic: 110 };
const TIME_AXIS_HEIGHT = 30;

/** Panes from top to bottom, with their heights in pixels. */
export function chartPanes(indicators) {
  return ['price', 'volume', ...['rsi', 'macd', 'stochastic'].filter((id) => indicators.includes(id))]
    .map((id) => ({ id, height: PANE_HEIGHTS[id] }));
}

export function chartHeight(indicators) {
  return chartPanes(indicators).reduce((sum, pane) => sum + pane.height, TIME_AXIS_HEIGHT);
}

// In the order of the panes: the chart adds a new pane below the ones it already has.
const INDICATOR_LINES = {
  sma: (bars) => [{ id: 'sma', label: 'SMA 20', pane: 'price', color: '#22d3ee', values: calculateSMA(bars, 20) }],
  bollinger: (bars) => {
    const { upper, lower } = calculateBollingerBands(bars, 20, 2);
    const style = { pane: 'price', color: '#8b5cf6', dash: 'dashed', thickness: 1 };
    return [
      { id: 'bollingerUpper', label: 'Bollinger upper', ...style, values: upper },
      { id: 'bollingerLower', label: 'Bollinger lower', ...style, values: lower },
    ];
  },
  vwap: (bars, interval) => [{
    id: 'vwap',
    label: isIntraday(interval) ? 'VWAP' : 'VWAP (14-bar rolling)',
    pane: 'price',
    color: '#db2777',
    values: calculateVWAP(bars, isIntraday(interval) ? bars.map((bar) => bar.session) : null),
  }],
  rsi: (bars) => [{ id: 'rsi', label: 'RSI 14', pane: 'rsi', color: '#f97316', values: calculateRSI(bars) }],
  macd: (bars) => {
    const { macd, signal } = calculateMACD(bars);
    return [
      { id: 'macd', label: 'MACD', pane: 'macd', color: '#22d3ee', values: macd },
      { id: 'macdSignal', label: 'MACD signal', pane: 'macd', color: '#fbbf24', dash: 'dashed', values: signal },
    ];
  },
  stochastic: (bars) => {
    const { percentK, percentD } = calculateStochasticOscillator(bars);
    return [
      { id: 'stochasticK', label: 'Stochastic %K', pane: 'stochastic', color: '#22d3ee', values: percentK },
      { id: 'stochasticD', label: 'Stochastic %D', pane: 'stochastic', color: '#fbbf24', dash: 'dashed', values: percentD },
    ];
  },
};

/**
 * Lines for the chosen indicators, worked out from the bars that have a price.
 * `warmup` are the bars before the chart starts: the averages need them to settle,
 * but nothing is drawn for them.
 */
export function indicatorSeries(bars, indicators, { warmup = [], interval } = {}) {
  const start = bars[0]?.time;
  const priced = [...warmup.filter((bar) => bar.time < start), ...bars].filter(hasPrice).map(asGiven);
  return Object.keys(INDICATOR_LINES).filter((id) => indicators.includes(id)).flatMap((id) => INDICATOR_LINES[id](priced, interval)).map(({ values, ...line }) => ({
    ...line,
    points: priced
      .map((bar, index) => ({ time: bar.time, value: values[index] }))
      .filter((point) => point.time >= start && Number.isFinite(point.value)),
  }));
}

/**
 * Daily forecast points as a line that leaves from the last close. `lower` and
 * `upper` are the 80% range. Empty on intraday charts, which have no daily bars.
 * A saved forecast can be some days old: `made` is the day and price it leaves from.
 */
export function forecastLine(points, { history, bars, interval, made = null }) {
  const last = bars.findLast(hasPrice);
  if (!last || !points?.length || isIntraday(interval)) return [];
  // The provider's date rules (time zone, date only) are those of the bars.
  const timeOf = (date) => barTime({ ...history.at(-1), date }, interval);
  const start = made ? bars.findLast((bar) => hasPrice(bar) && bar.time <= timeOf(made.asOf)) : last;
  if (!start) return [];
  const price = made ? made.lastClose : last.close;
  const line = [{ time: start.time, value: price, lower: price, upper: price }];
  const past = new Set(bars.map((bar) => bar.time)); // up to the last bar, only days the chart has
  for (const point of points) {
    const time = timeOf(point.date);
    if (time == null || time <= line.at(-1).time || (time <= last.time && !past.has(time)) || !Number.isFinite(point.value)) continue;
    line.push({ time, value: point.value, lower: point.lower ?? null, upper: point.upper ?? null });
  }
  return line.length > 1 ? line : [];
}

/** The second symbol on the times of the first; no value where it has no bar. */
export function alignCompare(history, bars, interval) {
  const closes = new Map(toBars(history, interval).filter(hasPrice).map((bar) => [bar.time, bar.close]));
  return bars.map(({ time }) => (closes.has(time) ? { time, value: closes.get(time) } : { time }));
}

/** Change between the first and last value in view. `from` and `to` are positions, both included. */
export function viewChange(points, from, to) {
  const inView = points.slice(Math.max(from, 0), to + 1).filter((point) => point.value != null);
  if (!inView.length) return null;
  const [first, last] = [inView[0], inView.at(-1)];
  return { from: first.time, to: last.time, first: first.value, last: last.value, percent: (last.value / first.value - 1) * 100 };
}

// ---------------------------------------------------------------------------
// Positions on the time axis. The axis counts bars, not days: position 0 is the
// first bar, and positions outside the data are allowed.
// ---------------------------------------------------------------------------

/** Every time on the axis, in order. Its index is the position on the axis. */
export function chartTimes(...lines) {
  return [...new Set(lines.flat().map((point) => point.time))].sort((a, b) => (a < b ? -1 : 1));
}

const seconds = (time) => (typeof time === 'string' ? Date.parse(time) / 1000 : time);

const averageStep = (times) => (times.length > 1
  ? (seconds(times.at(-1)) - seconds(times[0])) / (times.length - 1) : DAY);

export function timeToLogical(time, times) {
  if (!times.length) return null;
  const last = times.length - 1;
  const start = seconds(times[0]);
  const end = seconds(times[last]);
  const wholeDay = typeof time === 'string' && typeof times[0] === 'number';
  let target = seconds(time);
  if (typeof time === 'number' && typeof times[0] === 'string') target -= target % DAY;
  // A day on an intraday chart starts at its first bar, not at midnight.
  if (wholeDay && target < start && target + DAY > start) target = start;
  if (target < start) return (target - start) / averageStep(times);
  if (target > end) return last + (target - end) / averageStep(times);
  const next = times.findIndex((item) => seconds(item) >= target);
  return seconds(times[next]) === target || wholeDay ? next : next - 1; // otherwise the bar that contains it
}

export function logicalToTime(logical, times) {
  if (!times.length) return null;
  const index = Math.round(logical);
  if (index >= 0 && index < times.length) return times[index];
  const edge = index < 0 ? 0 : times.length - 1;
  const moment = Math.round(seconds(times[edge]) + (index - edge) * averageStep(times));
  return typeof times[0] === 'string'
    ? new Date(Math.round(moment / DAY) * DAY * 1000).toISOString().slice(0, 10) : moment;
}

/** The view after a key press, or null when the key does nothing. */
export function moveView(view, key) {
  if (!view) return null;
  const width = view.to - view.from;
  const change = (from, to) => ({ from: view.from + from * width, to: view.to + to * width });
  switch (key) {
    case 'ArrowLeft': return change(-0.1, -0.1);
    case 'ArrowRight': return change(0.1, 0.1);
    case '+': case '=': return width > 5 ? change(0.1, -0.1) : null;
    case '-': case '_': return change(-0.125, 0.125);
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

/**
 * Headlines on each bar: the last one that started by the time of publication.
 * Weekend news counts for the last session. An intraday chart takes only headlines
 * from a day it shows; those from before the open belong to the first bar.
 */
export function headlineCounts(news, bars, timeZone) {
  const priced = bars.filter(hasPrice);
  const dayOf = (date) => barTime({ date, exchangeTimezone: timeZone }, '1d');
  const barsOfDay = new Map();
  if (typeof priced[0]?.time === 'number') {
    for (const bar of priced) {
      const day = dayOf(new Date(bar.time * 1000).toISOString());
      barsOfDay.set(day, [...(barsOfDay.get(day) ?? []), bar]);
    }
  }
  const barFor = (publishedAt) => {
    const day = dayOf(publishedAt);
    if (day == null) return null;
    if (!barsOfDay.size) return priced.findLast((bar) => bar.time <= day);
    const session = barsOfDay.get(day);
    return session?.findLast((bar) => bar.time <= Date.parse(publishedAt) / 1000) ?? session?.[0];
  };
  const counts = new Map();
  for (const { publishedAt } of news ?? []) {
    const bar = barFor(publishedAt);
    if (bar) counts.set(bar.time, (counts.get(bar.time) ?? 0) + 1);
  }
  return counts;
}

/** `signals` are `{ time, signal }`, where signal is 'hold' or starts with 'buy' or 'sell'. */
export function buildMarkers({ signals, news, bars, timeZone }) {
  if (!bars.length) return [];
  const trades = (signals ?? []).filter((entry) => entry.time != null).flatMap(({ time, signal }) => {
    if (signal?.startsWith('buy')) return { time, position: 'belowBar', shape: 'arrowUp', color: '#10b981' };
    if (signal?.startsWith('sell')) return { time, position: 'aboveBar', shape: 'arrowDown', color: '#ef4444' };
    return [];
  });
  const headlines = [...headlineCounts(news, bars, timeZone).keys()]
    .map((time) => ({ time, position: 'aboveBar', shape: 'circle', color: '#d4d4d8', size: 0.7 }));
  return [...trades, ...headlines].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Words and numbers
// ---------------------------------------------------------------------------

/** Decimals that tell the labels of an axis from `low` to `high` apart; none when whole numbers do. */
export function labelDecimals(low, high) {
  const step = (high - low) / 10;
  return step > 0 ? Math.max(Math.ceil(-Math.log10(step)), 0) : 0;
}

/** The same for an axis with prices, which has at least the decimals a price has. */
export function axisDecimals(low, high) {
  return Math.max(priceDecimals(Math.max(Math.abs(low), Math.abs(high))), labelDecimals(low, high));
}

const intradayFormat = (timeZone, options) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: timeZone ?? 'UTC', ...options });
  } catch {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
  }
};

export function formatBarTime(time, { interval, timeZone } = {}) {
  if (time == null) return '--';
  if (typeof time === 'string') {
    const day = interval === '1mo' ? undefined : 'numeric';
    return new Date(time).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day });
  }
  return intradayFormat(timeZone, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  }).format(time * 1000);
}

/** Time-axis label on intraday charts. The chart itself only knows UTC. */
export function formatIntradayTick(time, timeZone, showsClock) {
  return intradayFormat(timeZone, showsClock
    ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { month: 'short', day: 'numeric' }).format(time * 1000);
}

/**
 * What the legend says about one bar; the latest priced bar when `time` is null. The change is from the bar
 * directly before, as in the heading and the watchlist, and is not known when that one has no price. Within a day
 * a minute without a trade is no gap, so there it is from the last price.
 */
export function barSummary(bars, time) {
  const at = time == null ? bars.findLastIndex(hasPrice) : bars.findIndex((bar) => bar.time === time);
  const bar = bars[at] ?? (time == null ? null : { time });
  if (!bar) return null;
  const earlier = bars.slice(0, Math.max(at, 0));
  const previous = typeof bar.time === 'string' ? earlier.at(-1) : earlier.findLast(hasPrice);
  const known = hasPrice(bar) && previous && hasPrice(previous);
  return { ...asGiven(bar), changePercent: known ? (bar.close / previous.close - 1) * 100 : null };
}

/** The forecast at one point. Its middle is only the last price, so that is not given. */
export const rangeText = ({ lower, upper }, currency) => `${formatPrice(lower, currency)} to ${formatPrice(upper, currency)}`;
export const opinionText = ({ value, lower, upper }, currency) => (
  `${formatPrice(value, currency)}${lower != null && upper != null ? `, 80% range ${rangeText({ lower, upper }, currency)}` : ''}`);

// No name for '1mo': over the longest range the provider sends quarters instead.
const BAR_NAMES = { '5m': '5-minute ', '15m': '15-minute ', '1d': 'daily ', '1wk': 'weekly ' };

/** The visible range in words. `from` and `to` are positions on the time axis. */
export function describeView({ symbol, interval, timeZone, bars, from, to, forecast = [], secondOpinion = [], compare = null }) {
  const inView = bars.slice(Math.max(from, 0), Math.max(to + 1, 0)).filter(hasPrice);
  if (!inView.length) return `${symbol}: no prices in view.`;
  const date = (time) => formatBarTime(time, { interval, timeZone });
  const [first, last] = [inView[0], inView.at(-1)];
  const high = inView.reduce((best, bar) => (bar.high > best.high ? bar : best));
  const low = inView.reduce((best, bar) => (bar.low < best.low ? bar : best));
  const count = `${inView.length} ${BAR_NAMES[interval] ?? ''}${inView.length === 1 ? 'bar' : 'bars'}`;
  const sentences = inView.length === 1 ? [
    `${symbol}, ${date(first.time)}, ${count}.`,
    `Close ${formatPrice(first.close)}, high ${formatPrice(first.high)}, low ${formatPrice(first.low)}.`,
  ] : [
    `${symbol}, ${date(first.time)} to ${date(last.time)}, ${count}.`,
    `The close went from ${formatPrice(first.close)} to ${formatPrice(last.close)} (${formatChange((last.close / first.close - 1) * 100)}).`,
    `High ${formatPrice(high.high)} on ${date(high.time)}, low ${formatPrice(low.low)} on ${date(low.time)}.`,
  ];
  const change = compare && viewChange(compare.points, from, to);
  if (change) {
    const late = change.from > first.time ? ` since its first bar here, ${date(change.from)}` : '';
    sentences.push(`${compare.symbol} changed by ${formatChange(change.percent)}${late}.`);
  }
  if (to >= bars.length) {
    const [range, opinion] = [forecast.at(-1), secondOpinion.at(-1)];
    if (range) sentences.push(`80% range on ${date(range.time)}: ${rangeText(range)}.`);
    if (opinion) sentences.push(`${SECOND_OPINION_NAME} for ${date(opinion.time)}: ${opinionText(opinion)}.`);
  }
  return sentences.join(' ');
}
