// The words of the reader's own calls. A row and the summary are those of GET /api/predictions.
import { formatChange, formatDay, formatPrice, formatShare } from './format.js';
import { HORIZON_WORDS } from './home.js';
import { fitsPrices } from './secondOpinion.js';

const FEW = 10; // marked calls: below this a percentage would say more than is known

function countText({ graded, right }) {
  if (!graded) return 'None marked yet.';
  return `${right} of ${graded} right${graded < FEW ? '' : ` (${formatShare(right / graded)})`}`;
}

/** The record of the reader, and of TimesFM and always guessing up on the same calls. */
export function recordText({ graded, right, withdrawn, secondOpinion, alwaysUp }) {
  return {
    mine: countText({ graded, right }),
    timesfm: countText(secondOpinion),
    alwaysUp: countText(alwaysUp),
    note: [
      graded > 0 && graded < FEW ? 'Fewer than ten marked calls are too few to judge by.' : null,
      withdrawn ? `${withdrawn} ${withdrawn === 1 ? 'call was withdrawn and is' : 'calls were withdrawn and are'} not counted.` : null,
    ].filter(Boolean).join(' '),
  };
}

/** What was called. The row has no currency of its own, so it gets one as `currency` where that is known. */
export function predictionText({ direction, horizonDays, startPrice, targetDate, currency }) {
  return `${direction === 'up' ? 'Up' : 'Down'} over ${HORIZON_WORDS[horizonDays]} from ${formatPrice(startPrice, currency)}, due ${formatDay(targetDate)}`;
}

const RESULTS = {
  right: ({ changePercent, actualDate }) => `Right: ${formatChange(changePercent)} by ${formatDay(actualDate)}.`,
  wrong: ({ changePercent, actualDate }) => `Wrong: ${formatChange(changePercent)} by ${formatDay(actualDate)}.`,
  unchanged: ({ actualDate }) => `Not counted: the price was the same on ${formatDay(actualDate)}.`,
  withdrawn: () => 'Withdrawn, not counted.',
  waiting: () => 'It is due, but the price for its result could not be loaded yet. The next visit tries again.',
};

/** How a call turned out, or how an open one stands. `stock` is `{ status, price, currency }`, undefined while it loads. */
export function standingText(row, stock) {
  if (row.status !== 'open') return RESULTS[row.status](row);
  if (!stock) return 'Loading the last price…';
  if (stock.status === 'not_found') return 'This ticker has no prices any more.';
  if (stock.status !== 'ok') return 'The last price could not be loaded.';
  const last = `Last price ${formatPrice(stock.price, stock.currency)}`;
  // The start price is in the shares of its day, and splits since then are not known here.
  return fitsPrices({ lastClose: row.startPrice }, { lastClose: stock.price })
    ? `${last}, ${formatChange((stock.price / row.startPrice - 1) * 100)} since the call.`
    : `${last}. It does not fit the start price, as after a stock split, so no change is shown. The result counts splits.`;
}
