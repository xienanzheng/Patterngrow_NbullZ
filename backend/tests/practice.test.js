import { describe, expect, it } from 'vitest';
import { advance, COST, monthlyRule, newPots, nextCheck, START } from '../utils/practice.js';

const bar = (date, close) => ({ date, close });
/** One bar on the last day of each of the twelve months of 2026, and then the ones given. */
const year = (closes, ...later) => [
  ...closes.map((close, i) => bar(new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10), close)), ...later,
];
const RISING = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
const FALLING = [...RISING].reverse();
const MONDAY = '2027-01-04';

describe('monthlyRule', () => {
  it('compares the last finished month with the average of the last ten', () => {
    // March to December: 12 to 21.
    expect(monthlyRule(year(RISING), '2027-01')).toEqual({ close: 21, average: 16.5, above: true });
    expect(monthlyRule(year(FALLING), '2027-01')).toEqual({ close: 10, average: 14.5, above: false });
  });

  it('takes the last close of a month, and nothing from the month that has started', () => {
    const bars = [bar('2026-12-01', 1), ...year(RISING).slice(2, -1), bar('2026-12-30', 1), bar('2026-12-31', 30), bar(MONDAY, 1)]
      .sort((a, b) => a.date.localeCompare(b.date));
    expect(monthlyRule(bars, '2027-01')).toEqual({ close: 30, average: 17.4, above: true });
  });

  it('is not above when it is level', () => {
    expect(monthlyRule(year(RISING.map(() => 0.1)), '2027-01').above).toBe(false);
  });

  it('says nothing with fewer than ten finished months', () => {
    expect(monthlyRule(year(RISING).slice(3), '2027-01')).toEqual({ close: 21, average: null, above: false });
    expect(monthlyRule([], '2027-01')).toEqual({ close: null, average: null, above: false });
  });
});

describe('newPots', () => {
  it('splits the money equally over the stocks that have prices', () => {
    const { pots, skipped, since } = newPots(new Map([['AAA', year(RISING)], ['GONE', null], ['BBB', year(FALLING)]]));
    expect(skipped).toEqual(['GONE']);
    expect(since).toBe('2026-12-31');
    expect(pots.AAA).toEqual({ value: START / 2, hold: START / 2, day: null, checked: null, invested: false, close: 21, average: 16.5, above: true });
    expect(pots.BBB.above).toBe(false);
  });

  it('starts nothing without prices', () => {
    expect(newPots(new Map([['GONE', null]]))).toBeNull();
  });
});

describe('nextCheck', () => {
  const at = (since, ...checked) => nextCheck({ since, pots: Object.fromEntries(checked.map((month, i) => [i, { checked: month }])) });
  it('is the next session, and then the first one of every month', () => {
    expect(at('2026-12-31', null, null)).toBe(MONDAY); // after New Year's Day and a weekend
    expect(at('2026-12-31', null, '2027-01')).toBe('2027-02-01');
    expect(at('2026-12-31', '2027-12')).toBe('2028-01-03');
  });
});

/** A practice account for these stocks that started at the end of 2026. */
const start = (stocks) => ({
  ...newPots(new Map(Object.entries(stocks).map(([symbol, bars]) => [symbol, bars.filter((one) => one.date < '2027')]))),
  trades: [],
  values: [],
});
const run = (state, stocks) => advance(state, new Map(Object.entries(stocks)));

describe('advance', () => {
  it('buys what is above its average at the first close, and holds the rest as cash', () => {
    const stocks = { AAA: year(RISING, bar(MONDAY, 22)), BBB: year(FALLING, bar(MONDAY, 9)) };
    const next = run(start(stocks), stocks);

    expect(next.trades).toEqual([{ day: MONDAY, symbol: 'AAA', side: 'buy', price: 22, amount: 250, close: 21, average: 16.5 }]);
    expect(next.pots.AAA).toMatchObject({ invested: true, day: MONDAY, checked: '2027-01', value: 250 * (1 - COST) });
    expect(next.pots.BBB).toMatchObject({ invested: false, value: 250 });
    // Just holding buys both, at the same cost.
    expect(next.values).toEqual([{ day: MONDAY, strategy: 250 * (1 - COST) + 250, hold: 500 * (1 - COST) }]);
  });

  it('follows the price of what it holds, and trades again only in a new month', () => {
    const bought = year(RISING, bar(MONDAY, 20));
    const first = run(start({ AAA: bought }), { AAA: bought });
    // Half the price, far under the average, but the month is not over.
    const fallen = [...bought, bar('2027-01-29', 10)];
    const second = run(first, { AAA: fallen });
    expect(second.trades).toHaveLength(1);
    expect(second.pots.AAA.value).toBeCloseTo(250 * (1 - COST), 8);

    // February: sold at its first close, for the price of that day.
    const february = [...fallen, bar('2027-02-01', 11)];
    const third = run(second, { AAA: february });
    expect(third.trades.at(-1)).toMatchObject({ day: '2027-02-01', symbol: 'AAA', side: 'sell', price: 11, close: 10 });
    expect(third.trades.at(-1).amount).toBeCloseTo(275 * (1 - COST), 8);
    expect(third.pots.AAA).toMatchObject({ invested: false, checked: '2027-02' });
    expect(third.pots.AAA.value).toBeCloseTo(275 * (1 - COST) ** 2, 8);
    expect(third.pots.AAA.hold).toBeCloseTo(275 * (1 - COST), 8);

    // Cash does not move with the price.
    const fourth = run(third, { AAA: [...february, bar('2027-02-02', 22)] });
    expect(fourth.pots.AAA.value).toBe(third.pots.AAA.value);
    expect(fourth.pots.AAA.hold).toBeCloseTo(2 * third.pots.AAA.hold, 8);
  });

  it('is not changed by a stock split, after which the provider restates every earlier price', () => {
    const before = year(RISING, bar(MONDAY, 20));
    const first = run(start({ AAA: before }), { AAA: before });
    const after = [...before, bar('2027-01-05', 20)].map(({ date, close }) => bar(date, close / 10));
    const second = run(first, { AAA: after });
    expect(second.pots.AAA.value).toBeCloseTo(first.pots.AAA.value, 8);
  });

  it('does nothing twice for the same day, and nothing without prices', () => {
    const stocks = { AAA: year(RISING, bar(MONDAY, 22)) };
    const next = run(start(stocks), stocks);
    expect(run(next, stocks)).toBeNull();
    expect(run(next, { AAA: null })).toBeNull();
  });

  it('catches up with a stock whose prices were missing on the day of the check', () => {
    const [aaa, bbb] = [year(RISING, bar(MONDAY, 22)), year(RISING, bar(MONDAY, 20))];
    const first = run(start({ AAA: aaa, BBB: bbb }), { AAA: aaa, BBB: null });
    expect(first.trades.map((trade) => trade.symbol)).toEqual(['AAA']);
    expect(first.pots.BBB).toMatchObject({ value: 250, hold: 250, day: null, checked: null });

    const second = run(first, { AAA: [...aaa, bar('2027-01-05', 22)], BBB: [...bbb, bar('2027-01-05', 25)] });
    expect(second.trades.at(-1)).toMatchObject({ day: '2027-01-05', symbol: 'BBB', side: 'buy', price: 25 });
    // Two days without prices are made up in one step.
    const third = run(second, { AAA: null, BBB: [...bbb, bar('2027-01-05', 25), bar('2027-01-06', 1), bar('2027-01-07', 50)] });
    expect(third.pots.BBB.value).toBeCloseTo(2 * second.pots.BBB.value, 8);
    expect(third.pots.AAA).toEqual(second.pots.AAA);
  });

  it('never trades at a close from before the start', () => {
    const stocks = { AAA: year(RISING) };
    expect(run(start(stocks), stocks)).toBeNull();
  });

  it('never changes the state it was given', () => {
    const stocks = { AAA: year(RISING, bar(MONDAY, 22)) };
    const state = start(stocks);
    const copy = structuredClone(state);
    run(state, stocks);
    expect(state).toEqual(copy);
  });

  it('keeps a stock out while it has fewer than ten finished months', () => {
    const young = year(RISING, bar(MONDAY, 50)).slice(5);
    const next = run(start({ NEW: young }), { NEW: young });
    expect(next.trades).toEqual([]);
    expect(next.pots.NEW).toMatchObject({ invested: false, average: null, checked: '2027-01' });
  });
});
