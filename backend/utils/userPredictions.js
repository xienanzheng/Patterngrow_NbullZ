// A reader's own calls that a stock goes up or down. They are marked by the rules of the saved forecasts.

import { gradeSnapshots, sharesSince, splitDays } from './accountability.js';

/** In trading days: 1 week, 1 month and 3 months. */
export const HORIZONS = [5, 20, 60];

/** The results of the rows of user_predictions that are due. `history` is daily and carries its `splits`. */
export function gradePredictions(rows, history, now) {
  const snapshots = rows.map((row) => ({
    forecast_model: row.id,
    snapshot_date: row.price_date,
    horizon: row.horizon,
    last_close: row.start_price,
    // Only the side counts: a call says nothing about how far the price goes.
    base: row.start_price * (row.direction === 'up' ? 1.01 : 0.99),
  }));
  const splits = splitDays(history.splits, history.at(-1));
  return gradeSnapshots(snapshots, history, now).rows.map(({ model, directionHit, snapshotDate, lastClose, actual, actualDate }) => ({
    id: model,
    outcome: directionHit == null ? 'unchanged' : directionHit ? 'right' : 'wrong',
    // In the shares of the call, as its start price is.
    actualPrice: actual * sharesSince(splits, snapshotDate),
    actualDate,
    // Both of these are in today's shares, so a split is no change.
    changePercent: ((actual - lastClose) / lastClose) * 100,
  }));
}

const wentTo = (row) => ((row.status === 'right') === (row.direction === 'up') ? 'up' : 'down');

/**
 * The record over rows of GET /api/predictions. An unchanged price is right for nobody and left out of `graded`,
 * and a call that waits for its result still counts as open. TimesFM and always saying up are counted on the
 * same marked calls, TimesFM only where it had a view.
 */
export function summarise(rows) {
  const graded = rows.filter((row) => ['right', 'wrong'].includes(row.status));
  const withOpinion = graded.filter((row) => row.secondOpinion);
  return {
    open: rows.filter((row) => ['open', 'waiting'].includes(row.status)).length,
    withdrawn: rows.filter((row) => row.status === 'withdrawn').length,
    graded: graded.length,
    right: graded.filter((row) => row.status === 'right').length,
    secondOpinion: { graded: withOpinion.length, right: withOpinion.filter((row) => row.secondOpinion === wentTo(row)).length },
    alwaysUp: { graded: graded.length, right: graded.filter((row) => wentTo(row) === 'up').length },
  };
}
