import { sessionDate, side } from './backtesting.js';
import { addTradingDays } from './tradingDays.js';

// A strategy that trades by itself with pretend money. Nothing here knows a broker, so it can never send an order.

export const START = 500; // US dollars, split equally over the stocks
export const COST = 0.001; // of every trade: the gap between the buying and the selling price
export const MONTHS = 10;

/**
 * What the rule says in `month` (YYYY-MM) about a stock with these finished daily bars: whether the last close of the
 * month before is above the average of the last ten such closes. `average` is null while there are fewer than ten.
 */
export function monthlyRule(bars, month) {
  const closes = new Map();
  for (const bar of bars) {
    const its = sessionDate(bar).slice(0, 7);
    if (its < month) closes.set(its, bar.close);
  }
  const last = [...closes.values()].slice(-MONTHS);
  const close = last.at(-1) ?? null;
  if (last.length < MONTHS) return { close, average: null, above: false };
  const average = last.reduce((sum, value) => sum + value, 0) / MONTHS;
  return { close, average, above: side(close, average, close) > 0 };
}

const lastDay = (histories) => [...histories.values()].filter((bars) => bars?.length).map((bars) => sessionDate(bars.at(-1))).sort().at(-1);

/**
 * A new account with one pot of money for each stock in `histories`, a Map from ticker to finished daily bars. Without any
 * prices it is null. In a pot, `value` is what the strategy has and `hold` what buying on the first day and keeping it would
 * have. Both are amounts and not shares, because the provider restates earlier prices after a stock split.
 */
export function newPots(histories) {
  const since = lastDay(histories);
  if (!since) return null;
  const priced = [...histories].filter(([, bars]) => bars?.length);
  const money = START / priced.length;
  const month = addTradingDays(since, 1).slice(0, 7);
  return {
    since, // the first trades are at a later close than this
    pots: Object.fromEntries(priced.map(([symbol, bars]) => [symbol, {
      value: money, hold: money, day: null, checked: null, invested: false, ...monthlyRule(bars, month),
    }])),
    skipped: [...histories.keys()].filter((symbol) => !histories.get(symbol)?.length),
  };
}

/** The day at whose close the rule is checked next: the first session after the start, and then of every month. */
export function nextCheck({ since, pots }) {
  const checked = Object.values(pots).map((pot) => pot.checked ?? '').sort().at(-1);
  if (!checked) return addTradingDays(since, 1);
  const [year, month] = checked.split('-').map(Number);
  return addTradingDays(new Date(Date.UTC(year, month, 0)), 1);
}

/**
 * The account after the newest close in `histories`, or null when that day is done already. The first time in a month that
 * a stock has prices, the rule is checked with the months before, and a trade is made at the close of that day.
 */
export function advance(state, histories) {
  const day = lastDay(histories);
  if (!day || day <= (state.values.at(-1)?.day ?? state.since)) return null;

  const month = day.slice(0, 7);
  const trades = [];
  const pots = Object.fromEntries(Object.entries(state.pots).map(([symbol, before]) => {
    const bars = histories.get(symbol);
    const latest = bars?.at(-1);
    // Without newer prices the pot waits. The next run catches up from the day it stands at.
    if (!latest || sessionDate(latest) <= (before.day ?? state.since)) return [symbol, before];

    const pot = { ...before, day: sessionDate(latest) };
    if (before.day) {
      const growth = latest.close / bars.findLast((bar) => sessionDate(bar) <= before.day).close;
      pot.hold *= growth;
      if (pot.invested) pot.value *= growth;
    } else pot.hold *= 1 - COST;

    if (pot.checked !== month && pot.day.startsWith(month)) {
      Object.assign(pot, monthlyRule(bars, month), { checked: month });
      if (pot.above !== pot.invested) {
        trades.push({
          day: pot.day, symbol, side: pot.above ? 'buy' : 'sell', price: latest.close, amount: pot.value, close: pot.close, average: pot.average,
        });
        pot.value *= 1 - COST;
        pot.invested = pot.above;
      }
    }
    return [symbol, pot];
  }));

  const total = (field) => Object.values(pots).reduce((sum, pot) => sum + pot[field], 0);
  return {
    ...state,
    pots,
    trades: [...state.trades, ...trades],
    values: [...state.values, { day, strategy: total('value'), hold: total('hold') }],
  };
}
