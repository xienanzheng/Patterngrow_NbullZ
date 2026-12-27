import { describe, expect, it } from 'vitest';
import { formatMoment } from '../../frontend/src/utils/format.js';
import { attentionList, HORIZON_WORDS, isNewAccount, myStockRows } from '../../frontend/src/utils/home.js';

// Wednesday. The last price of a US stock is of the same day.
const TODAY = '2026-12-23';
const stock = (symbol, change = {}) => ({
  symbol, status: 'ok', price: 100, changePercent: 0.4, currency: 'USD', asOf: '2026-12-23T21:00:00.000Z', usualMovePercent: 1.5,
  ranges: { 5: { lower: 95, upper: 106 }, 20: { lower: 90, upper: 112 }, 60: { lower: 80, upper: 125 } }, ...change,
});
const gone = (symbol) => ({
  symbol, status: 'not_found', price: null, changePercent: null, currency: null, asOf: null, usualMovePercent: null, ranges: null,
});
const alert = (symbol, triggeredAt = '2026-12-22T22:05:00.000Z') => ({
  id: `${symbol} ${triggeredAt}`, symbol, message: `${symbol} signal score turned from buy to sell: -0.35 (Sell).`, triggeredAt,
});
const call = (symbol, targetDate, change = {}) => ({ symbol, direction: 'up', horizonDays: 5, targetDate, status: 'open', ...change });
const list = (parts) => attentionList({ stocks: [], alerts: [], predictions: [], today: TODAY, ...parts });

describe('what to look at first', () => {
  it('has a line for each of the four reasons, in the order of the reasons', () => {
    expect(list({
      stocks: [gone('GONE'), stock('MOVED', { changePercent: -6.2 }), stock('CALM')],
      predictions: [call('CALLED', '2026-12-28')],
      alerts: [alert('RANG')],
    })).toEqual([
      { symbol: 'RANG', reason: `An alert went off ${formatMoment('2026-12-22T22:05:00.000Z')}.` },
      { symbol: 'CALLED', reason: 'Your 1 week call ends Dec 28, 2026.' },
      { symbol: 'MOVED', reason: 'Moved −6.20% today. A usual day is about 1.50%.' },
      { symbol: 'GONE', reason: 'No prices any more.' },
    ]);
  });

  it('has nothing when nothing stands out', () => {
    expect(list({ stocks: [stock('CALM')], predictions: [call('CALLED', '2027-01-27')] })).toEqual([]);
  });

  it('names a stock once, for the first of its reasons', () => {
    expect(list({
      stocks: [stock('AAPL', { changePercent: 7 }), stock('MSFT', { changePercent: 7 })],
      alerts: [alert('AAPL', '2026-12-22T22:05:00.000Z'), alert('AAPL', '2026-12-21T22:05:00.000Z')],
      predictions: [call('AAPL', '2026-12-24'), call('MSFT', '2026-12-28', { horizonDays: 20 }), call('MSFT', '2026-12-24')],
    })).toEqual([
      { symbol: 'AAPL', reason: `An alert went off ${formatMoment('2026-12-22T22:05:00.000Z')}.` },
      { symbol: 'MSFT', reason: 'Your 1 week call ends Dec 24, 2026.' }, // the one that ends first
    ]);
  });

  it('holds five stocks at most, and the first reasons win', () => {
    const stocks = [gone('GONE'), ...[3.8, 9, -12, 4].map((changePercent, i) => stock(`MOVED${i}`, { changePercent }))];
    const lines = list({ stocks, alerts: [alert('RANG')], predictions: [call('CALLED', '2026-12-24')] });
    expect(lines.map(({ symbol }) => symbol)).toEqual(['RANG', 'CALLED', 'MOVED2', 'MOVED1', 'MOVED3']);
  });

  it('never gives a score as a reason, also not that of an alert', () => {
    const lines = list({ alerts: [alert('RANG')], stocks: [stock('AAPL', { score: 0.9, conviction: { score: 0.9, label: 'Strong Buy' } })] });
    expect(lines.map(({ symbol }) => symbol)).toEqual(['RANG']);
    expect(lines[0].reason).not.toMatch(/score|buy|sell/i);
  });
});

describe('a call that ends soon', () => {
  const ends = (today, targetDate, change) => list({ today, predictions: [call('AAPL', targetDate, change)] }).length === 1;

  it('is one with three weekdays or fewer to go', () => {
    expect(ends('2026-12-07', '2026-12-10')).toBe(true);
    expect(ends('2026-12-07', '2026-12-11')).toBe(false);
    // From Thursday, over a weekend: Friday, Monday, Tuesday.
    expect(ends('2026-12-10', '2026-12-15')).toBe(true);
    expect(ends('2026-12-10', '2026-12-16')).toBe(false);
    expect(ends('2026-12-12', '2026-12-16')).toBe(true); // from Saturday
    expect(ends('2026-12-10', '2026-12-10')).toBe(true); // the day itself
  });

  it('is still open: not withdrawn, marked, or waiting for its result', () => {
    for (const status of ['withdrawn', 'right', 'wrong', 'unchanged', 'waiting']) expect(ends(TODAY, '2026-12-24', { status })).toBe(false);
  });

  it('is named by its length', () => {
    expect(HORIZON_WORDS).toEqual({ 5: '1 week', 20: '1 month', 60: '3 months' });
    const words = (horizonDays) => list({ predictions: [call('AAPL', '2026-12-28', { horizonDays })] })[0].reason;
    expect(words(20)).toBe('Your 1 month call ends Dec 28, 2026.');
    expect(words(60)).toBe('Your 3 month call ends Dec 28, 2026.');
  });
});

describe('an unusual move', () => {
  const reason = (change, today = TODAY) => list({ today, stocks: [stock('AAPL', change)] })[0]?.reason;

  it('is at least 2%', () => {
    expect(reason({ changePercent: 2, usualMovePercent: 0.3 })).toBe('Moved +2.00% today. A usual day is about 0.30%.');
    expect(reason({ changePercent: -1.99, usualMovePercent: 0.3 })).toBeUndefined();
  });

  it('is at least two and a half times the usual day of this stock', () => {
    expect(reason({ changePercent: -10, usualMovePercent: 4 })).toBe('Moved −10.00% today. A usual day is about 4.00%.');
    expect(reason({ changePercent: 9.9, usualMovePercent: 4 })).toBeUndefined();
  });

  it('needs to be known, and so does the usual day', () => {
    expect(reason({ changePercent: null })).toBeUndefined();
    expect(reason({ changePercent: 30, usualMovePercent: null })).toBeUndefined();
  });

  it('is only of today when the last price is', () => {
    expect(reason({ changePercent: 8 }, '2026-12-26')).toBe('Moved +8.00% on its last trading day. A usual day is about 1.50%.');
  });

  it('is no news once the stock has stopped trading', () => {
    expect(reason({ changePercent: -60 }, '2026-12-28')).toContain('Moved −60.00%'); // three weekdays later
    expect(reason({ changePercent: -60 }, '2026-12-29')).toBeUndefined();
  });
});

describe('the rows of your stocks', () => {
  const points = (value) => ({ 5: { date: '2026-12-30', value: value + 1 }, 20: { date: '2027-01-22', value }, 60: { date: '2027-03-22', value: value - 5 } });
  const saved = {
    AAPL: { secondOpinion: { asOf: '2026-12-22', lastClose: 80, points: points(84) }, news: { sentiment: 0.4, articleCount: 8, asOf: '2026-12-22' } },
  };
  const row = (change, parts) => myStockRows({ stocks: [stock('AAPL', change)], saved, horizonDays: 20, ...parts })[0];

  it('have the price, and the range in percent from it', () => {
    expect(row()).toMatchObject({ symbol: 'AAPL', status: 'ok', price: 100, changePercent: 0.4, currency: 'USD' });
    for (const [horizonDays, lower, upper] of [[5, -5, 6], [20, -10, 12], [60, -20, 25]]) {
      const { range } = row({}, { horizonDays });
      expect(range.lowerPercent).toBeCloseTo(lower, 10);
      expect(range.upperPercent).toBeCloseTo(upper, 10);
    }
  });

  it('have the change TimesFM expects from its own last close, not from the price now', () => {
    expect(row().secondOpinion).toBeCloseTo(5, 10);
    expect(row({}, { horizonDays: 5 }).secondOpinion).toBeCloseTo(6.25, 10);
    expect(row({}, { horizonDays: 60 }).secondOpinion).toBeCloseTo(-1.25, 10);
  });

  it('leave TimesFM out when its price does not fit, as after a split', () => {
    expect(row({ price: 20 })).toMatchObject({ price: 20, secondOpinion: null, news: 0.4 });
  });

  it('have null for every part that is missing', () => {
    const none = { range: null, secondOpinion: null, news: null };
    expect(row({ ranges: null }, { saved: {} })).toMatchObject({ price: 100, ...none });
    expect(row({ ranges: null }, { saved: undefined })).toMatchObject(none); // not loaded
    expect(row({ ranges: null }, { saved: { AAPL: { secondOpinion: null, news: null } } })).toMatchObject(none);
    // A forecast without this day, and news with fewer than three headlines.
    expect(row({}, { saved: { AAPL: { secondOpinion: { asOf: '2026-12-22', lastClose: 80, points: { 5: null, 20: null, 60: null } }, news: { sentiment: null, articleCount: 2, asOf: '2026-12-22' } } } }))
      .toMatchObject({ secondOpinion: null, news: null });
  });

  it('keep a ticker that no longer exists once, without figures, and all the others with theirs', () => {
    const rows = myStockRows({ stocks: [gone('GONE'), stock('AAPL')], saved, horizonDays: 20 });
    expect(rows.map(({ symbol, status, price }) => [symbol, status, price])).toEqual([['GONE', 'not_found', null], ['AAPL', 'ok', 100]]);
    expect(rows[0]).toMatchObject({ changePercent: null, range: null, secondOpinion: null, news: null });
    expect(rows[1].secondOpinion).toBeCloseTo(5, 10);
  });
});

describe('a new account', () => {
  const nothing = { home: { alerts: [], missing: [] }, stocks: { rows: [] }, predictions: { rows: [] } };

  it('has no stock, no call and no alert', () => {
    expect(isNewAccount(nothing)).toBe(true);
    expect(isNewAccount({ ...nothing, stocks: { rows: [stock('AAPL')] } })).toBe(false);
    expect(isNewAccount({ ...nothing, predictions: { rows: [call('AAPL', '2026-12-28')] } })).toBe(false);
    expect(isNewAccount({ ...nothing, home: { alerts: [alert('AAPL')], missing: [] } })).toBe(false);
  });

  it('is not assumed while something is loading or could not be read', () => {
    for (const part of ['home', 'stocks', 'predictions']) expect(isNewAccount({ ...nothing, [part]: null })).toBe(false);
    expect(isNewAccount({ ...nothing, home: { alerts: [], missing: ['alerts'] } })).toBe(false);
    // Before the tables of My page exist, only the last visit is missing.
    expect(isNewAccount({ ...nothing, home: { alerts: [], missing: ['visit'] } })).toBe(true);
  });
});
