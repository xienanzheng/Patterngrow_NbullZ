import { hasClose } from './backtesting.js';

/**
 * The newest daily bar with a price, the bar directly before it and the change between the two in percent.
 * The change is `null` when that earlier bar has no price: from an older one it would be the change of more
 * than a day. `history` has every bar, also those without a price.
 */
export function dayChange(history) {
  const index = history.findLastIndex(hasClose);
  const [latest = null, previous = null] = [history[index], history[index - 1]];
  return {
    latest,
    previous,
    changePercent: hasClose(latest) && hasClose(previous) ? ((latest.close - previous.close) / previous.close) * 100 : null,
  };
}
