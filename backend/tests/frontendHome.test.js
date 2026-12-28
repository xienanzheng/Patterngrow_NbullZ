import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHoldings } from '../../frontend/src/services/api.js';
import { formatMoment } from '../../frontend/src/utils/format.js';
import {
  attentionList, countsTyped, failedText, holdingsView, HORIZON_WORDS, isInUse, keepEarlier, myStockRows, periodText, savedProblem, symbolsOf, uncheckedText,
  visitAfter,
} from '../../frontend/src/utils/home.js';
import { adapters } from '../brokers/index.js';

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

  // Its last price is of the next day in UTC.
  it('is of today for a coin on an evening in the US', () => {
    expect(reason({ changePercent: 8, asOf: '2026-12-24T02:30:00.000Z' })).toBe('Moved +8.00% today. A usual day is about 1.50%.');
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

describe('an account in use', () => {
  const answered = (data) => ({ data, error: null });
  const loading = { data: null, error: null };
  const failed = { data: null, error: 'Something went wrong.' };
  const home = (change) => answered({ alerts: [], saved: {}, missing: [], ...change });
  const nothing = { home: home(), stocks: answered({ rows: [] }), predictions: answered({ rows: [] }) };

  it('is not one without a stock, a call and an alert', () => {
    expect(isInUse(nothing)).toBe(false);
    // Before the tables of My page exist, only the last visit is missing.
    expect(isInUse({ ...nothing, home: home({ missing: ['visit'] }) })).toBe(false);
  });

  it('has any one of them, whatever is still loading', () => {
    const all = { home: loading, stocks: loading, predictions: loading };
    expect(isInUse({ ...all, stocks: answered({ rows: [stock('AAPL')] }) })).toBe(true);
    expect(isInUse({ ...all, predictions: answered({ rows: [call('AAPL', '2026-12-28')] }) })).toBe(true);
    expect(isInUse({ ...all, home: home({ alerts: [alert('AAPL')] }) })).toBe(true);
    // The prices of the stocks can take much longer than what is saved for them.
    expect(isInUse({ ...all, home: home({ saved: { AAPL: { secondOpinion: null, news: null } } }) })).toBe(true);
  });

  it('is not assumed while something is loading', () => {
    for (const part of ['home', 'stocks', 'predictions']) expect(isInUse({ ...nothing, [part]: loading })).toBe(false);
  });

  it('is assumed when something could not be read', () => {
    for (const part of ['home', 'stocks', 'predictions']) expect(isInUse({ ...nothing, [part]: failed })).toBe(true);
    expect(isInUse({ ...nothing, home: home({ missing: ['alerts'] }) })).toBe(true);
  });
});

describe('what could not be loaded', () => {
  const home = (missing = [], error = null) => ({ data: { alerts: [], saved: {}, missing }, error });
  const none = { data: null, error: 'Offline.' };

  it('is from before while there are figures, and not there only when there are none', () => {
    expect(failedText('Your stocks', true)).toBe('Your stocks could not be refreshed, so what you see is from before.');
    expect(failedText('Your stocks', false)).toBe('Your stocks could not be loaded.');
  });

  it('is named beside what to look at first', () => {
    const text = (change) => uncheckedText({
      home: home(), predictions: { data: { rows: [] }, error: null }, stocks: { data: { rows: [stock('AAPL')] }, error: null }, ...change,
    });
    const old = { data: { rows: [] }, error: 'Offline.' };
    expect(text()).toBe('');
    expect(text({ home: { data: null, error: null } })).toBe(''); // still loading
    expect(text({ home: none, predictions: none, stocks: none })).toBe('Could not be checked: alerts, your calls, prices.');
    expect(text({ home: home([], 'Offline.'), predictions: old, stocks: old }))
      .toBe('Could not be refreshed, so what you see is from before: alerts, your calls, prices.');
    expect(text({ home: home(['alerts']), stocks: old }))
      .toBe('Could not be checked: alerts. Could not be refreshed, so what you see is from before: prices.');
    expect(text({ home: home(['alerts'], 'Offline.') })).toBe('Could not be checked: alerts.'); // there are none from before
    const someMissing = { rows: [stock('AAPL'), stock('MSFT', { status: 'unavailable' })] };
    expect(text({ stocks: { data: someMissing, error: null } })).toBe('Could not be checked: some prices.');
    expect(text({ stocks: { data: someMissing, error: 'Offline.' } })).toBe('Could not be refreshed, so what you see is from before: prices.');
  });

  it('is named below the stocks: TimesFM only where it is shown, and the news', () => {
    expect(savedProblem(home(), true)).toBe('');
    expect(savedProblem({ data: null, error: null }, true)).toBe(''); // still loading
    expect(savedProblem(home(['secondOpinion']), true)).toBe('TimesFM could not be loaded.');
    expect(savedProblem(home(['secondOpinion']), false)).toBe('');
    expect(savedProblem(home(['watchlist']), true)).toBe('TimesFM and News could not be loaded.'); // it says whose they are
    expect(savedProblem(none, false)).toBe('News could not be loaded.');
    expect(savedProblem(home([], 'Offline.'), true)).toBe('TimesFM and News could not be refreshed, so what you see is from before.');
    expect(savedProblem(home(['news'], 'Offline.'), true))
      .toBe('News could not be loaded. TimesFM could not be refreshed, so what you see is from before.');
  });
});

describe('a refresh that got only some parts', () => {
  const part = (value) => ({ secondOpinion: `opinion ${value}`, news: `news ${value}` });
  const before = { since: '2026-12-20T10:00:00Z', alerts: [alert('AAPL')], saved: { AAPL: part(1), MSFT: part(1) }, missing: [] };
  const after = { since: '2026-12-22T10:00:00Z', alerts: [alert('MSFT')], saved: { AAPL: part(2), KO: part(2) }, missing: [] };
  const blank = (key) => Object.fromEntries(Object.entries(after.saved).map(([symbol, saved]) => [symbol, { ...saved, [key]: null }]));

  it('is taken as it is when nothing is missing, or when there is nothing from before', () => {
    expect(keepEarlier(before, after)).toBe(after);
    const partly = { ...after, alerts: [], missing: ['alerts'] };
    expect(keepEarlier(null, partly)).toBe(partly);
    const other = { rows: [] }; // of another request
    expect(keepEarlier({ rows: [1] }, other)).toBe(other);
  });

  it('keeps the earlier alerts and the earlier time of the visit', () => {
    expect(keepEarlier(before, { ...after, alerts: [], missing: ['alerts'] })).toEqual({ ...after, alerts: before.alerts, missing: [], kept: ['alerts'] });
    expect(keepEarlier(before, { ...after, since: null, missing: ['visit'] })).toEqual({ ...after, since: before.since, missing: [], kept: ['visit'] });
  });

  it('keeps what was saved for each stock, one part or both', () => {
    expect(keepEarlier(before, { ...after, saved: blank('news'), missing: ['news'] })).toEqual({
      ...after, missing: [], kept: ['news'], saved: { AAPL: { secondOpinion: 'opinion 2', news: 'news 1' }, KO: { secondOpinion: 'opinion 2', news: null } },
    });
    // Without the watchlist the server does not know the stocks.
    expect(keepEarlier(before, { ...after, saved: {}, missing: ['watchlist'] })).toEqual({ ...after, saved: before.saved, missing: [], kept: ['secondOpinion', 'news'] });
  });

  it('still names what was missing before as well, and keeps a part more than once', () => {
    const lost = { ...before, alerts: [], saved: {}, missing: ['alerts', 'watchlist'] };
    const again = { since: null, alerts: [], saved: {}, missing: ['visit', 'alerts', 'watchlist'] };
    expect(keepEarlier(lost, again)).toEqual({ since: before.since, alerts: [], saved: {}, missing: ['alerts', 'secondOpinion', 'news'], kept: ['visit'] });
    const twice = keepEarlier(keepEarlier(before, again), again);
    expect(twice).toEqual({ ...before, kept: ['visit', 'alerts', 'secondOpinion', 'news'] });
  });

  it('is said beside what it kept', () => {
    const home = (kept) => ({ data: { ...before, kept }, error: null });
    const text = (kept) => uncheckedText({ home: home(kept), predictions: { data: { rows: [] }, error: null }, stocks: { data: { rows: [] }, error: null } });
    expect(text(['alerts'])).toBe('Could not be refreshed, so what you see is from before: alerts.');
    expect(text(['news'])).toBe('');
    expect(savedProblem(home(['news']), true)).toBe('News could not be refreshed, so what you see is from before.');
    expect(savedProblem(home(['secondOpinion', 'news']), true)).toBe('TimesFM and News could not be refreshed, so what you see is from before.');
    expect(savedProblem(home(['secondOpinion']), false)).toBe('');
  });

  it('says which days the alerts are from', () => {
    const lastVisit = `Your last visit was ${formatMoment(before.since)}`;
    expect(periodText(before)).toBe(`${lastVisit}.`);
    expect(periodText({ ...before, since: null })).toBe('This is your first visit, so this covers the last 7 days.');
    expect(periodText({ ...before, since: null, missing: ['visit'] })).toBe('The time of your last visit could not be loaded, so this covers the last 7 days.');
    // The server looks back 7 days when it cannot read the visit.
    expect(periodText({ ...before, kept: ['visit'] })).toBe(`${lastVisit}. This covers the last 7 days.`);
    expect(periodText({ ...before, kept: ['visit', 'alerts'] })).toBe(`${lastVisit}.`);
  });
});

describe('a visit', () => {
  const answer = (change) => ({ since: null, alerts: [], saved: {}, missing: [], ...change });
  /** How often the server is told of a visit while the page goes through these steps: [shown, data]. */
  const told = (...steps) => {
    let visit = { before: null, seen: false };
    let count = 0;
    for (const [shown, data] of steps) {
      const next = visitAfter(visit, { shown, data });
      if (next.seen && !visit.seen) count += 1;
      visit = next;
    }
    return count;
  };
  const [first, second, third] = [answer(), answer(), answer()];

  it('counts once for an opening, when its answer is there', () => {
    expect(told([true, null])).toBe(0);
    expect(told([true, null], [true, first])).toBe(1);
    expect(told([true, null], [true, first], [true, second])).toBe(1); // a renewed token loads again
  });

  it('counts again for the next opening, but not with the answer that was there before', () => {
    expect(told([true, first], [false, first], [true, first])).toBe(1);
    expect(told([true, first], [false, first], [true, first], [true, second])).toBe(2);
  });

  it('does not count while the page is hidden, also when the answer comes then', () => {
    expect(told([true, null], [false, null], [false, first])).toBe(0);
    expect(told([true, null], [false, null], [false, first], [true, first], [true, second])).toBe(1);
  });

  // MyPage gives a page in a hidden browser tab as not shown.
  it('does not count when the page was loaded in a browser tab that nobody has looked at', () => {
    expect(told([false, null], [false, first])).toBe(0);
  });

  it('counts once when the reader first looks at that tab, with the answer that comes then', () => {
    expect(told([false, null], [false, first], [true, first], [true, second], [true, third])).toBe(1);
    expect(told([false, null], [false, first], [true, first])).toBe(0); // not with the one from before
  });

  it('does not count without the newest alerts, or the reader would never see them', () => {
    expect(told([true, answer({ missing: ['alerts'] })])).toBe(0);
    expect(told([true, first], [false, first], [true, answer({ kept: ['alerts'] })])).toBe(1);
    expect(told([true, answer({ missing: ['alerts'] })], [true, third])).toBe(1);
    expect(told([true, answer({ missing: ['visit', 'news'] })])).toBe(1);
  });
});

describe('the saved symbols', () => {
  const rows = (...symbols) => symbols.map((symbol) => ({ symbol }));

  it('are the same whatever the order of the list, and change with a stock', () => {
    expect(symbolsOf(rows('MSFT', 'AAPL'))).toBe('AAPL MSFT');
    expect(symbolsOf(rows('AAPL', 'MSFT'))).toBe('AAPL MSFT');
    expect(symbolsOf(rows('AAPL'))).toBe('AAPL');
    expect(symbolsOf([])).toBe('');
  });

  it('are not known until the list has loaded', () => {
    expect(symbolsOf(null)).toBeNull();
  });
});

// Two real accounts and a practice one, as /api/broker/holdings gives them.
const ACCOUNTS = [
  { broker: 'snaptrade', id: 'one', institution: 'Robinhood', isPaper: false },
  { broker: 'ibkr', id: 'two', institution: 'Interactive Brokers', isPaper: false },
  { broker: 'alpaca', id: 'practice', institution: 'Alpaca', isPaper: true },
];
const held = (accountId, symbol, change) => ({
  broker: ACCOUNTS.find(({ id }) => id === accountId).broker, accountId, symbol, name: null,
  quantity: 10, averageCost: 90, price: 100, value: 1000, gain: 100, gainPercent: 11.1, currency: 'USD', ...change,
});
const atBrokers = (positions, change) => ({ accounts: ACCOUNTS, positions, omitted: 0, problems: [], asOf: '2026-12-23T21:00:00.000Z', ...change });
const NO_BROKER = atBrokers([], { accounts: [] });
/** The same for a reader who has only connected the practice account. */
const inPractice = (positions, change) => atBrokers(positions, { accounts: ACCOUNTS.filter(({ isPaper }) => isPaper), ...change });
const typedRow = (symbol, change) => ({
  id: `${symbol} 1`, symbol, shares: 2, costBasis: 150, openedAt: null, currency: 'USD', price: 200, notFound: false, cost: 300, value: 400, pnl: 100, pnlPct: 33.3,
  splitNotice: null, costNotice: null, ...change,
});
const NOTHING_TYPED = { rows: [], summary: {} };
const LEFT_OUT = 'Positions typed on the Portfolio tab are not counted here while a real account is connected.';
const row = (symbol, change) => ({ symbol, name: null, quantity: 10, value: 1000, gain: 100, currency: 'USD', isPaper: false, ...change });

describe('your holdings', () => {
  const view = (positions, change) => holdingsView({ broker: atBrokers(positions, change), typed: null });

  it('have one row for a stock that is held in two accounts', () => {
    expect(view([
      held('one', 'AAPL', { name: 'Apple Inc.' }), held('one', 'MSFT'), held('two', 'AAPL', { quantity: 2.5, value: 251, gain: -40 }),
    ])).toEqual({
      source: 'broker',
      total: 2251,
      currency: 'USD',
      rows: [row('AAPL', { name: 'Apple Inc.', quantity: 12.5, value: 1251, gain: 60 }), row('MSFT')],
      notes: [],
      typedNote: LEFT_OUT,
    });
  });

  it('never add practice money to real money', () => {
    expect(view([held('practice', 'AAPL', { value: 5000 }), held('one', 'AAPL')])).toEqual({
      source: 'broker',
      total: 1000,
      currency: 'USD',
      rows: [row('AAPL'), row('AAPL', { value: 5000, isPaper: true })],
      notes: ['Practice accounts are listed last and are not in the total.'],
      typedNote: LEFT_OUT,
    });
  });

  it('have a total of practice money when there is no other, and say so', () => {
    expect(view([held('practice', 'AAPL'), held('practice', 'MSFT')])).toMatchObject({ total: 2000, notes: ['This is practice money.'] });
  });

  it('list other currencies and leave them out of the total', () => {
    const toronto = { value: 700, gain: 70, currency: 'CAD' };
    expect(view([held('one', 'RY.TO', toronto), held('one', 'AAPL')])).toMatchObject({
      total: 1000,
      rows: [row('RY.TO', toronto), row('AAPL')],
      notes: ['1 holding is not given in US dollars, so it is not in the total.'],
    });
    expect(view([held('one', 'RY.TO', toronto), held('one', 'TD.TO', toronto)])).toMatchObject({
      total: null, notes: ['2 holdings are not given in US dollars, so they are not in the total.'],
    });
  });

  it('are not added up over two currencies', () => {
    const { total, rows } = view([held('one', 'SHOP'), held('two', 'SHOP', { currency: 'CAD' })]);
    expect([total, rows.map(({ currency, value }) => [currency, value])]).toEqual([1000, [['USD', 1000], ['CAD', 1000]]]);
  });

  // T is AT&T in New York and Telus in Toronto, so what has no ticker of this site may be two stocks with one name.
  it('are never added up without a ticker', () => {
    const foreign = { name: 'T', currency: 'CAD' };
    expect(view([held('two', null, foreign), held('two', null, foreign), held('one', 'T')]).rows)
      .toEqual([row(null, foreign), row(null, foreign), row('T')]);
  });

  it('count shares that were sold short against the others', () => {
    const short = { quantity: -4, value: -400, gain: 20 };
    expect(view([held('one', 'TSLA', short), held('one', 'AAPL', short), held('two', 'AAPL')])).toMatchObject({
      total: 200, rows: [row('TSLA', short), row('AAPL', { quantity: 6, value: 600, gain: 120 })], notes: [],
    });
  });

  it('do not guess a figure that a broker leaves out', () => {
    const unknown = { price: null, value: null, gain: null };
    expect(view([held('one', 'AAPL'), held('two', 'AAPL', unknown), held('one', 'MSFT')])).toMatchObject({
      total: 1000,
      rows: [row('AAPL', { quantity: 20, value: null, gain: null }), row('MSFT')],
      notes: ['1 holding has no value from one of your accounts, so it is not in the total.'],
    });
    expect(view([held('one', 'AAPL', unknown), held('one', 'MSFT', unknown)])).toMatchObject({
      total: null, notes: ['2 holdings have no price right now, so they are not in the total.'],
    });
  });

  it('say whether one account gives no value for a stock, or none does', () => {
    const unknown = { price: null, value: null, gain: null };
    expect(view([
      held('one', 'AAPL', unknown), held('two', 'AAPL'), held('one', 'MSFT'), held('two', 'MSFT', unknown),
      held('one', 'NVDA', unknown), held('two', 'NVDA', unknown),
    ])).toMatchObject({
      total: null,
      notes: [
        '2 holdings have no value from one of your accounts, so they are not in the total.',
        '1 holding has no price right now, so it is not in the total.',
      ],
    });
    // A value in another currency, or of practice money, is not the value of this one.
    expect(view([held('one', 'SHOP', unknown), held('two', 'SHOP', { currency: 'CAD' }), held('practice', 'SHOP')]).notes)
      .toContain('1 holding has no price right now, so it is not in the total.');
  });

  it('name a broker that did not answer, beside the holdings at the others', () => {
    const problems = [{ broker: 'ibkr', code: 'UNREACHABLE', message: 'The broker could not be reached. Please try again.' }];
    const notes = ['The holdings at Interactive Brokers are not all here. The broker could not be reached. Please try again.'];
    expect(view([held('one', 'AAPL')], { problems })).toMatchObject({ source: 'broker', total: 1000, rows: [row('AAPL')], notes });
    // Alone too: this reader has a broker, so what was typed is not what they hold.
    expect(holdingsView({ broker: { ...NO_BROKER, problems }, typed: { rows: [typedRow('AAPL')] } }))
      .toEqual({ source: 'broker', total: null, currency: 'USD', rows: [], notes, typedNote: null }); // nobody knows whether it is a real account
  });

  it('know the name of every broker', () => {
    for (const { id, name } of adapters) {
      expect(view([], { problems: [{ broker: id, code: 'UNREACHABLE', message: 'Try again.' }] }).notes).toEqual([`The holdings at ${name} are not all here. Try again.`]);
    }
  });

  it('say how many the server left out', () => {
    expect(view([held('one', 'AAPL')], { omitted: 3 }).notes).toEqual(['3 other holdings are not shown here, so this is not everything in your accounts.']);
    expect(view([held('one', 'AAPL')], { omitted: 1 }).notes).toEqual(['1 other holding is not shown here, so this is not everything in your accounts.']);
  });

  it('are the ones typed by hand when no broker is connected', () => {
    const typed = { rows: [typedRow('AAPL'), typedRow('RY.TO', { currency: 'CAD' }), typedRow('AAPL', { shares: 1, value: 200, pnl: -20 }), typedRow('GONE', { price: null, value: null, pnl: null })] };
    expect(holdingsView({ broker: NO_BROKER, typed })).toEqual({
      source: 'typed',
      total: 600,
      currency: 'USD',
      rows: [
        row('AAPL', { quantity: 3, value: 600, gain: 80 }), row('RY.TO', { quantity: 2, value: 400, currency: 'CAD' }),
        row('GONE', { quantity: 2, value: null, gain: null }),
      ],
      notes: ['1 holding is not given in US dollars, so it is not in the total.', '1 holding has no price right now, so it is not in the total.'],
      typedNote: null,
    });
  });

  it('are the typed ones first, with their own total, while every connected account is a practice one', () => {
    const broker = inPractice([held('practice', 'AAPL', { value: 5000 }), held('practice', 'MSFT')]);
    const [aapl, msft] = [row('AAPL', { value: 5000, isPaper: true }), row('MSFT', { isPaper: true })];
    expect(holdingsView({ broker, typed: { rows: [typedRow('NVDA'), typedRow('AAPL')] } })).toEqual({
      source: 'typed',
      total: 800,
      currency: 'USD',
      rows: [row('NVDA', { quantity: 2, value: 400 }), row('AAPL', { quantity: 2, value: 400 }), aapl, msft],
      notes: ['Practice accounts are listed last and are not in the total.'],
      typedNote: null,
    });
    // Practice money does not step in for a total that is not known.
    expect(holdingsView({ broker, typed: { rows: [typedRow('RY.TO', { currency: 'CAD' })] } }).total).toBeNull();
    expect(holdingsView({ broker, typed: NOTHING_TYPED })).toEqual({
      source: 'broker', total: 6000, currency: 'USD', rows: [aapl, msft], notes: ['This is practice money.'], typedNote: null,
    });
    expect(holdingsView({ broker: inPractice([]), typed: { rows: [typedRow('AAPL')] } }))
      .toEqual({ source: 'typed', total: 400, currency: 'USD', rows: [row('AAPL', { quantity: 2, value: 400 })], notes: [], typedNote: null });
  });

  it('are not the typed ones while an account may be a real one', () => {
    const typed = { rows: [typedRow('NVDA')] };
    const down = (broker) => [{ broker, code: 'UNREACHABLE', message: 'Try again.' }];
    const symbols = (broker) => holdingsView({ broker, typed }).rows.map(({ symbol }) => symbol);
    expect(symbols(atBrokers([held('practice', 'AAPL')]))).toEqual(['AAPL']); // the real accounts are empty
    expect(symbols(inPractice([held('practice', 'AAPL')], { problems: down('ibkr') }))).toEqual(['AAPL']);
    // Here the account is known, and only what is in it is missing.
    expect(holdingsView({ broker: inPractice([], { problems: down('alpaca') }), typed }))
      .toMatchObject({ source: 'typed', total: 400, notes: ['The holdings at Alpaca are not all here. Try again.'] });
  });

  // Two purchases of one stock are one row here, so it is named once.
  it('say whose typed shares or cost may be wrong', () => {
    const split = {
      shares: 10, value: 1200, pnl: -10800,
      splitNotice: 'Split listed after you saved this: 10 for 1 on 2024-06-10. Check your shares and cost per share.',
    };
    const pence = {
      shares: 1000, value: 750, pnl: -69250, currency: 'GBP',
      costNotice: 'This cost may be in pence. The price here is in GBP. If so, press Edit and divide the cost by 100.',
    };
    const notes = (...rows) => holdingsView({ broker: NO_BROKER, typed: { rows } }).notes;
    expect(notes(typedRow('AAPL'), typedRow('NVDA', split), typedRow('NVDA', split)))
      .toEqual(['The shares or cost you typed for NVDA may be wrong, and so may the figures here. Open portfolio to check.']);
    expect(notes(typedRow('NVDA', split), typedRow('VOD.L', pence))).toEqual([
      'The shares or cost you typed for NVDA, VOD.L may be wrong, and so may the figures here. Open portfolio to check.',
      '1 holding is not given in US dollars, so it is not in the total.',
    ]);
  });

  it('are nothing at all without a broker and without a typed one', () => {
    expect(holdingsView({ broker: NO_BROKER, typed: NOTHING_TYPED })).toEqual({ source: 'none', total: null, currency: 'USD', rows: [], notes: [], typedNote: null });
    // An account that is connected and empty is not the same.
    expect(view([])).toEqual({ source: 'broker', total: null, currency: 'USD', rows: [], notes: [], typedNote: LEFT_OUT });
  });

  const down = (isPaper) => [{ broker: 'alpaca', code: 'UNREACHABLE', message: 'Try again.', isPaper }];

  it('are still the typed ones when the only connection is a practice one that does not answer', () => {
    const broker = { ...NO_BROKER, problems: down(true) };
    expect(countsTyped(broker)).toBe(true);
    expect(holdingsView({ broker, typed: { rows: [typedRow('NVDA')] } })).toEqual({
      source: 'typed', total: 400, currency: 'USD', rows: [row('NVDA', { quantity: 2, value: 400 })],
      notes: ['The holdings at Alpaca are not all here. Try again.'], typedNote: null,
    });
    for (const isPaper of [false, null, undefined]) expect(countsTyped({ ...NO_BROKER, problems: down(isPaper) })).toBe(false);
  });

  // The server gives it once for each kind of money.
  it('tell the same trouble at one broker once', () => {
    expect(view([], { problems: [...down(true), ...down(false)] }).notes).toEqual(['The holdings at Alpaca are not all here. Try again.']);
  });

  it('say that typed positions are left out also when the real account does not answer', () => {
    expect(view([], { accounts: [], problems: down(false) }).typedNote).toBe(LEFT_OUT);
    expect(view([], { accounts: [], problems: down(null) }).typedNote).toBeNull();
  });

  it('are the typed ones alone when the brokers could not be asked, and say so', () => {
    expect(holdingsView({ broker: null, typed: { rows: [typedRow('NVDA')] }, failure: 'Something went wrong.' })).toEqual({
      source: 'typed', total: 400, currency: 'USD', rows: [row('NVDA', { quantity: 2, value: 400 })],
      notes: ['What you hold at a connected broker could not be checked, so this is only what you typed on the Portfolio tab. Something went wrong.'], typedNote: null,
    });
  });

  it('are those at the brokers alone when the typed ones could not be loaded, and say so', () => {
    expect(holdingsView({ broker: inPractice([held('practice', 'AAPL')]), typed: null, failure: 'Please wait a minute.' })).toEqual({
      source: 'broker', total: 1000, currency: 'USD', rows: [row('AAPL', { isPaper: true })],
      notes: ['Positions typed on the Portfolio tab could not be loaded, so any that you have are missing here. Please wait a minute.', 'This is practice money.'],
      typedNote: null,
    });
  });
});

describe('loading your holdings', () => {
  const serve = (answers) => vi.stubGlobal('fetch', vi.fn(async (path) => {
    const [status, body] = answers[path];
    return new Response(JSON.stringify(body), { status });
  }));
  const asked = () => fetch.mock.calls.map(([path, { headers }]) => [path, headers.Authorization]);
  const failed = { ...NO_BROKER, problems: [{ broker: 'alpaca', code: 'UNREACHABLE', message: 'Try again.' }] };
  afterEach(() => vi.unstubAllGlobals());

  it('asks the brokers first, and for what was typed only when no account is a real one', async () => {
    const typed = { rows: [typedRow('AAPL')], summary: {} };
    for (const broker of [NO_BROKER, inPractice([held('practice', 'AAPL')])]) {
      serve({ '/api/broker/holdings': [200, broker], '/api/positions': [200, typed] });
      expect(await getHoldings('token-1')).toEqual({ broker, typed });
      expect(asked()).toEqual([['/api/broker/holdings', 'Bearer token-1'], ['/api/positions', 'Bearer token-1']]);
    }
    for (const broker of [atBrokers([held('one', 'AAPL')]), failed]) {
      serve({ '/api/broker/holdings': [200, broker] });
      expect(await getHoldings('token-1')).toEqual({ broker, typed: null });
    }
  });

  const NO = [500, { error: 'Something went wrong.' }];
  const typed = { rows: [typedRow('AAPL')], summary: {} };

  it('gives what was typed when the brokers cannot be asked, with the reason', async () => {
    serve({ '/api/broker/holdings': NO, '/api/positions': [200, typed] });
    expect(await getHoldings('token-1')).toEqual({ broker: null, typed, failure: 'Something went wrong.' });
  });

  it('gives what is at the brokers when the typed positions cannot be loaded, with the reason', async () => {
    const practice = inPractice([held('practice', 'AAPL')]);
    for (const broker of [practice, { ...NO_BROKER, problems: [{ broker: 'alpaca', code: 'UNREACHABLE', message: 'Try again.', isPaper: true }] }]) {
      serve({ '/api/broker/holdings': [200, broker], '/api/positions': NO });
      expect(await getHoldings('token-1')).toEqual({ broker, typed: null, failure: 'Something went wrong.' });
    }
  });

  // The page then keeps the figures that it has, and says that they are from before.
  it('fails when nothing is left to show', async () => {
    for (const answers of [
      { '/api/broker/holdings': NO, '/api/positions': [500, { error: 'Another reason.' }] },
      { '/api/broker/holdings': NO, '/api/positions': [200, NOTHING_TYPED] },
      { '/api/broker/holdings': [200, NO_BROKER], '/api/positions': NO },
    ]) {
      serve(answers);
      await expect(getHoldings('token-1')).rejects.toThrow('Something went wrong.');
    }
  });
});
