import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSecondOpinion } from '../../frontend/src/services/api.js';
import {
  loadSecondOpinionShown, opinionForInterval, saveSecondOpinionShown, secondOpinionView,
} from '../../frontend/src/utils/secondOpinion.js';

const POINTS = Array.from({ length: 60 }, (_, index) => ({
  date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10), value: 100 + index, lower: 90, upper: 170,
}));
const saved = (change = {}) => ({
  symbol: 'AAPL', status: 'ok', model: 'timesfm-2.5', asOf: '2026-12-24', lastClose: 100, points: POINTS, ...change,
});

afterEach(() => vi.unstubAllGlobals());

describe('the choice to show the second opinion', () => {
  const store = (value) => {
    const stored = new Map(value == null ? [] : [['pg:second-opinion:v1', value]]);
    vi.stubGlobal('localStorage', { getItem: (key) => stored.get(key) ?? null, setItem: (key, next) => stored.set(key, next) });
  };

  it('is off until the reader turns it on, and is remembered in this browser', () => {
    store();
    expect(loadSecondOpinionShown()).toBe(false);
    saveSecondOpinionShown(true);
    expect(loadSecondOpinionShown()).toBe(true);
    saveSecondOpinionShown(false);
    expect(loadSecondOpinionShown()).toBe(false);
  });

  it('is off when something else is stored', () => {
    store('yes');
    expect(loadSecondOpinionShown()).toBe(false);
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadSecondOpinionShown()).toBe(false);
    expect(() => saveSecondOpinionShown(true)).not.toThrow();
  });
});

describe('what the page says about the second opinion', () => {
  it('is the saved forecast, with the day and price it was made at', () => {
    expect(secondOpinionView('AAPL', saved(), 103)).toEqual({ opinion: { asOf: '2026-12-24', lastClose: 100, points: POINTS } });
    expect(secondOpinionView('AAPL', saved())).toHaveProperty('opinion'); // the prices are still loading
  });

  it('gives a reason instead of an old forecast, and when there is none', () => {
    expect(secondOpinionView('AAPL', saved({ status: 'stale' }), 100)).toEqual({ missing: 'The last second opinion is from Dec 24, 2026, too old to show.' });
    expect(secondOpinionView('TSLA', saved({ status: 'missing', asOf: null, lastClose: null, points: [] }), 100))
      .toEqual({ missing: 'No second opinion is saved for TSLA. TimesFM runs on weekday evenings, for stocks on a watchlist.' });
  });

  it('never calls a failed request an empty one', () => {
    expect(secondOpinionView('AAPL', null, 100)).toEqual({ missing: 'The second opinion could not be loaded. Press Refresh to try again.' });
  });

  it.each([['no points', { points: [] }], ['no list of points', { points: undefined }], ['no price', { lastClose: null }], ['no day', { asOf: null }]])(
    'shows nothing from an answer with %s',
    (_label, change) => expect(secondOpinionView('AAPL', saved(change), 100).missing).toMatch(/^No second opinion is saved for AAPL\./),
  );

  // Saved prices are not restated when a stock splits: after 10 for 1 the line would sit ten times too high.
  it('leaves out a forecast made at a price that no longer fits', () => {
    const { missing, opinion } = secondOpinionView('AAPL', saved({ lastClose: 1000 }), 100);
    expect(opinion).toBeUndefined();
    expect(missing).toBe('The second opinion of Dec 24, 2026 is not shown. It was made at a price of 1,000.00, and the stock has split or moved sharply since.');
    expect(secondOpinionView('AAPL', saved({ lastClose: 150 }), 100)).toHaveProperty('missing'); // 3 for 2
    expect(secondOpinionView('AAPL', saved({ lastClose: 10 }), 100)).toHaveProperty('missing'); // shares merged
    expect(secondOpinionView('AAPL', saved({ lastClose: 125 }), 100)).toHaveProperty('opinion'); // a bad week
  });
});

describe('its points on the chart', () => {
  const opinion = { asOf: '2026-12-24', lastClose: 100, points: POINTS };

  it('are all there on daily charts and none on intraday ones', () => {
    expect(opinionForInterval(opinion, [], '1d')).toEqual(opinion);
    expect(opinionForInterval(opinion, [], '5m').points).toEqual([]);
  });

  it('share the dates of the main forecast on weekly and monthly charts, so the time axis gets no extra steps', () => {
    // Made a day later than the second opinion, so every fifth day is another day.
    const forecast = [{ date: POINTS[5].date }, { date: POINTS[10].date }, { date: '2027-04-01' }];
    expect(opinionForInterval(opinion, forecast, '1wk').points).toEqual([POINTS[5], POINTS[10]]);
  });

  it('are thinned on their own when there is no main forecast', () => {
    expect(opinionForInterval(opinion, [], '1wk').points).toHaveLength(12);
    expect(opinionForInterval(opinion, [], '1mo').points).toEqual([POINTS[20], POINTS[41]]);
  });

  it('are nothing without an opinion', () => {
    expect(opinionForInterval(null, [], '1d')).toBeNull();
    expect(opinionForInterval(undefined, [], '1d')).toBeNull();
  });
});

describe('the request', () => {
  it('names the symbol and can be cancelled', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(saved()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { signal } = new AbortController();
    expect(await getSecondOpinion('^GSPC', { signal })).toEqual(saved());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/analytics/second-opinion?symbol=%5EGSPC');
    expect(fetchMock.mock.calls[0][1].signal).toBe(signal);
  });
});
