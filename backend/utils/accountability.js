// Forecast accountability: snapshot what the models said, then grade those
// snapshots against what actually happened once the horizon has passed.

import { hasClose, sessionDate } from './backtesting.js';
import { FORECAST_MODEL, RETIRED_MODELS } from './predictions.js';
import { supabaseAdmin } from './supabaseClient.js';
import { addTradingDays, isFinishedSession, tradingCalendar } from './tradingDays.js';

// One length only, so that a model's hit rates are about one thing. jobs/daily/run.py saves the same.
export const RECORDED_HORIZON = 60;
const DAILY_JOB_MODEL = 'timesfm-2.5';
// Every name a forecast was ever saved under.
export const RECORDED_MODELS = [FORECAST_MODEL, DAILY_JOB_MODEL, ...RETIRED_MODELS];
// 120 price dates old enough to grade, after up to 24 that are not (see fetchSnapshots).
const ROWS_PER_MODEL = 144;

export function isForecastRecordingConfigured() {
  return Boolean(supabaseAdmin);
}

/** Saves the last point of a forecast under the exchange day of the last price it was made from. */
export async function logForecastSnapshot({
  symbol, priceDate, lastClose, forecastModel, base, lower, upper, convictionScore, convictionLabel, probUp,
}) {
  if (!supabaseAdmin) return false;
  try {
    // One row per symbol, price date and model. A later one replaces it, keeping a score that is not sent again.
    const { error } = await supabaseAdmin.from('forecast_log').upsert({
      symbol,
      snapshot_date: priceDate,
      last_close: lastClose,
      forecast_model: forecastModel,
      horizon: RECORDED_HORIZON,
      base,
      lower,
      upper,
      conviction_score: convictionScore,
      conviction_label: convictionLabel,
      prob_up: probUp,
    }, { onConflict: 'symbol,snapshot_date,forecast_model' }).abortSignal(AbortSignal.timeout(5_000));
    if (error) throw error;
    return true;
  } catch {
    // Table may not exist yet; the log is best-effort by design.
    console.warn('forecast_log write unavailable.');
    return false;
  }
}

const share = (rows, hit) => (rows.length ? rows.filter(hit).length / rows.length : null);

function summarise(rows) {
  const directed = rows.filter((row) => row.directionHit != null);
  return {
    graded: rows.length,
    bandHitRate: share(rows.filter((row) => row.inBand != null), (row) => row.inBand),
    directionHitRate: share(directed, (row) => row.directionHit),
    // How often the price rose anyway, which is what always saying "up" would have scored.
    upShare: share(directed, (row) => row.actual > row.lastClose),
  };
}

/**
 * Compares saved forecasts, newest first, with what happened. `history` is daily and carries its `splits`.
 * A forecast counts once its target session has closed, and each model once per price date.
 */
export function gradeSnapshots(snapshots, history, now = new Date()) {
  const latest = history.at(-1);
  const calendar = tradingCalendar(history);
  const sessions = history.map(sessionDate);
  const closes = new Map(history.filter((bar) => hasClose(bar) && isFinishedSession(bar, now))
    .map((bar) => [sessionDate(bar), Number(bar.close)]));
  const closedDays = [...closes.keys()];
  const splits = history.splits.map(({ date, ratio }) => ({ day: sessionDate({ ...latest, date }), ratio }));
  const counted = new Set();
  const rows = [];

  snapshots.forEach((snap) => {
    const model = snap.forecast_model;
    // Older rows carry the day they were saved, so weekend and holiday copies belong to the session before.
    // A forecast from before the first price is left out: later splits are not all known.
    const priceDate = sessions.findLast((day) => day <= snap.snapshot_date);
    if (!priceDate || counted.has(`${model} ${priceDate}`)) return;
    counted.add(`${model} ${priceDate}`);

    // The same calendar that dated the forecast. The daily job uses the US one for every stock.
    const targetDate = model === DAILY_JOB_MODEL
      ? addTradingDays(priceDate, snap.horizon)
      : addTradingDays(priceDate, snap.horizon, calendar);
    const actualDate = closedDays.find((day) => day >= targetDate);
    if (!actualDate) return;

    // Yahoo restates every earlier price after a split; what was saved is still in the shares of its day.
    const ratio = splits.filter(({ day }) => day > priceDate).reduce((product, split) => product * split.ratio, 1);
    const restated = (value) => (value == null ? null : Number(value) / ratio);
    const [lastClose, base, lower, upper] = [snap.last_close, snap.base, snap.lower, snap.upper].map(restated);
    const actual = closes.get(actualDate);
    // A forecast equal to the last price makes no direction call, and an unchanged price has none to compare.
    const [called, moved] = [Math.sign(base - lastClose), Math.sign(actual - lastClose)];

    rows.push({
      snapshotDate: priceDate,
      targetDate,
      actualDate,
      model,
      horizon: snap.horizon,
      lastClose,
      base,
      lower,
      upper,
      actual,
      inBand: lower != null && upper != null ? actual >= lower && actual <= upper : null,
      directionHit: called && moved ? called === moved : null,
      convictionLabel: snap.conviction_label ?? null,
      probUp: snap.prob_up != null ? Number(snap.prob_up) : null,
    });
  });

  rows.sort((a, b) => b.snapshotDate.localeCompare(a.snapshotDate));
  const models = Object.fromEntries([...new Set(rows.map((row) => row.model))]
    .map((model) => [model, summarise(rows.filter((row) => row.model === model))]));
  return { rows, models };
}

/** Saved forecasts that can have reached their date, newest first and as many of every model. */
export async function fetchSnapshots(symbol, now = new Date()) {
  // Sixty sessions are 60 days for crypto and at least 84 for a stock, whose newest 24 days grading leaves out.
  const newest = new Date(now.getTime() - RECORDED_HORIZON * 86_400_000).toISOString().slice(0, 10);
  const byModel = await Promise.all(RECORDED_MODELS.map(async (model) => {
    const { data, error } = await supabaseAdmin
      .from('forecast_log')
      .select('*')
      .eq('symbol', symbol)
      .eq('forecast_model', model)
      .eq('horizon', RECORDED_HORIZON)
      .lte('snapshot_date', newest)
      .order('snapshot_date', { ascending: false })
      .limit(ROWS_PER_MODEL)
      .abortSignal(AbortSignal.timeout(5_000));
    if (error) throw error;
    return data ?? [];
  }));
  return byModel.flat();
}
