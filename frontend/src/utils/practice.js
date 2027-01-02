import { formatDay, formatPrice } from './format.js';

export const START = 500; // as in backend/utils/practice.js

const reasonOf = ({ close, average }, above) => (average == null
  ? 'Fewer than 10 full months of prices'
  : `${formatPrice(close)}, ${above ? 'above' : 'not above'} its average of ${formatPrice(average)}`);

const ORDER = ['Held', 'To buy', 'Cash'];

/** What the page shows of the account that /api/practice gives. */
export function practiceView({ since, nextCheck, pots, trades, values, skipped }) {
  const last = values.at(-1);
  const result = (value) => ({ value, change: ((value - START) / START) * 100 });
  return {
    strategy: result(last?.strategy ?? START),
    hold: result(last?.hold ?? START),
    chart: [{ date: since, strategy: START, hold: START }, ...values.map(({ day, strategy, hold }) => ({ date: day, strategy, hold }))],
    status: last
      ? `Last updated after the close on ${formatDay(last.day)}. It checks the rule again after the close on ${formatDay(nextCheck)}.`
      : `Started. It makes its first trades after the close on ${formatDay(nextCheck)}.`,
    stocks: Object.entries(pots)
      .map(([symbol, pot]) => ({
        symbol,
        state: pot.invested ? 'Held' : pot.above ? 'To buy' : 'Cash',
        reason: reasonOf(pot, pot.above),
        value: pot.value,
        hold: pot.hold,
      }))
      .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.symbol.localeCompare(b.symbol)),
    trades: trades.map((trade) => ({
      day: trade.day,
      what: `${trade.side === 'buy' ? 'Bought' : 'Sold'} ${trade.symbol}`,
      price: trade.price,
      amount: trade.amount,
      reason: reasonOf(trade, trade.side === 'buy'),
    })).reverse(),
    skipped: skipped.length ? `Left out, because there are no prices for them: ${skipped.join(', ')}.` : null,
  };
}
