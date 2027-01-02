import { describe, expect, it } from 'vitest';
import { practiceView } from '../../frontend/src/utils/practice.js';

const pot = (changes) => ({ value: 100, hold: 100, day: '2027-01-04', checked: '2027-01', invested: false, close: 9, average: 10, above: false, ...changes });
const account = (changes) => ({
  startedAt: '2027-01-02T18:00:00+00:00',
  since: '2026-12-31',
  nextCheck: '2027-02-01',
  skipped: [],
  trades: [],
  values: [{ day: '2027-01-04', strategy: 499.75, hold: 499.5 }, { day: '2027-01-05', strategy: 510, hold: 480 }],
  pots: { AAA: pot({ invested: true, above: true, close: 12, value: 110 }), BBB: pot() },
  ...changes,
});

describe('practiceView', () => {
  it('compares the strategy with holding, from the same start', () => {
    const view = practiceView(account());
    expect(view.strategy).toEqual({ value: 510, change: 2 });
    expect(view.hold).toEqual({ value: 480, change: -4 });
    expect(view.chart[0]).toEqual({ date: '2026-12-31', strategy: 500, hold: 500 });
    expect(view.chart.at(-1)).toEqual({ date: '2027-01-05', strategy: 510, hold: 480 });
    expect(view.status).toBe('Last updated after the close on Jan 5, 2027. It checks the rule again after the close on Feb 1, 2027.');
  });

  it('lists what it holds first, each with its reason', () => {
    const { stocks } = practiceView(account({ pots: { ZZZ: pot({ invested: true, above: true, close: 12 }), NEW: pot({ average: null }), AAA: pot() } }));
    expect(stocks.map(({ symbol, state, reason }) => [symbol, state, reason])).toEqual([
      ['ZZZ', 'Held', '12.00, above its average of 10.00'],
      ['AAA', 'Cash', '9.00, not above its average of 10.00'],
      ['NEW', 'Cash', 'Fewer than 10 full months of prices'],
    ]);
  });

  it('says before the first close what it is going to do', () => {
    const waiting = { day: null, checked: null };
    const view = practiceView(account({ nextCheck: '2027-01-04', values: [], pots: { AAA: pot({ ...waiting, above: true, close: 12 }), BBB: pot(waiting) } }));
    expect(view.status).toBe('Started. It makes its first trades after the close on Jan 4, 2027.');
    expect(view.stocks.map(({ symbol, state }) => [symbol, state])).toEqual([['AAA', 'To buy'], ['BBB', 'Cash']]);
    expect(view.strategy).toEqual({ value: 500, change: 0 });
  });

  it('shows the newest trade first, with its reason', () => {
    const trade = { day: '2027-01-04', symbol: 'AAA', side: 'buy', price: 20, amount: 250, close: 12, average: 10 };
    const { trades } = practiceView(account({ trades: [trade, { ...trade, day: '2027-02-01', side: 'sell', price: 8, close: 9 }] }));
    expect(trades).toEqual([
      { day: '2027-02-01', what: 'Sold AAA', price: 8, amount: 250, reason: '9.00, not above its average of 10.00' },
      { day: '2027-01-04', what: 'Bought AAA', price: 20, amount: 250, reason: '12.00, above its average of 10.00' },
    ]);
  });

  it('names the tickers that were left out', () => {
    expect(practiceView(account()).skipped).toBeNull();
    expect(practiceView(account({ skipped: ['GONE', 'WRONG'] })).skipped).toBe('Left out, because there are no prices for them: GONE, WRONG.');
  });
});
