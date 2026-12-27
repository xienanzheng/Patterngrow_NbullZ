import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSecondOpinion } from '../../frontend/src/services/api.js';
import {
  loadSecondOpinionShown, opinionForInterval, saveSecondOpinionShown, SECOND_OPINION_TEST, secondOpinionView,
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
    vi.stubGlobal('localStorage', {
      getItem: (key) => stored.get(key) ?? null, setItem: (key, next) => stored.set(key, next), removeItem: (key) => stored.delete(key),
    });
  };

  it('is not made until the reader makes it, and is remembered in this browser for that account only', () => {
    store();
    expect(loadSecondOpinionShown('user-1')).toBeNull();
    saveSecondOpinionShown('user-1', true);
    expect(loadSecondOpinionShown('user-1')).toBe(true);
    saveSecondOpinionShown('user-1', false);
    expect(loadSecondOpinionShown('user-1')).toBe(false);
    expect(loadSecondOpinionShown('user-2')).toBeNull();
  });

  it('is that of the first account to sign in when it was made before accounts were told apart', () => {
    store('off');
    expect(loadSecondOpinionShown('user-1')).toBe(false);
    expect(loadSecondOpinionShown('user-2')).toBeNull();
    expect(loadSecondOpinionShown('user-1')).toBe(false);
  });

  it('is not made when something else is stored', () => {
    store('yes');
    expect(loadSecondOpinionShown('user-1')).toBeNull();
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadSecondOpinionShown('user-1')).toBeNull();
    expect(() => saveSecondOpinionShown('user-1', true)).not.toThrow();
  });
});

// The daily prices of a page: the finished days up to Dec 28 and a newest price on the 29th.
const prices = (closes = {}, lastClose = 103) => ({
  lastClose,
  recentCloses: Object.entries({ '2026-12-23': 99, '2026-12-24': 100, '2026-12-28': 102, ...closes }).map(([date, close]) => ({ date, close })),
});

describe('what the page says about the second opinion', () => {
  it('gives both measured misses', () => {
    expect(SECOND_OPINION_TEST).toBe('TimesFM, an AI model from Google. In testing it missed by slightly more than the main forecast (12.8% against 12.1% at 60 days).');
  });

  it('is the saved forecast, with the day and price it was made at', () => {
    expect(secondOpinionView('AAPL', saved(), prices())).toEqual({ opinion: { asOf: '2026-12-24', lastClose: 100, points: POINTS } });
    expect(secondOpinionView('AAPL', saved())).toHaveProperty('opinion'); // the prices are still loading
  });

  it('gives a reason instead of an old forecast', () => {
    expect(secondOpinionView('AAPL', saved({ status: 'stale' }), prices())).toEqual({ missing: 'The last second opinion is from Dec 24, 2026, too old to show.' });
  });

  // The server also answers 'missing' when it cannot read its table, so the page must not say that nothing is saved.
  it('does not say why there is none, because it cannot know', () => {
    expect(secondOpinionView('TSLA', saved({ status: 'missing', asOf: null, lastClose: null, points: [] }), prices()))
      .toEqual({ missing: 'There is no second opinion for TSLA right now. TimesFM runs on weekday evenings, for stocks on your watchlist.' });
  });

  it('never calls a failed request an empty one', () => {
    expect(secondOpinionView('AAPL', null, prices())).toEqual({ missing: 'The second opinion could not be loaded. Press Refresh to try again.' });
  });

  it.each([['no points', { points: [] }], ['no list of points', { points: undefined }], ['no price', { lastClose: null }], ['no day', { asOf: null }]])(
    'shows nothing from an answer with %s',
    (_label, change) => expect(secondOpinionView('AAPL', saved(change), prices()).missing).toMatch(/^There is no second opinion for AAPL right now\./),
  );
});

// Saved prices are not restated when a stock splits: after 10 for 1 the line would sit ten times too high.
describe('a forecast from before a stock split', () => {
  it('is left out, with the reason', () => {
    expect(secondOpinionView('AAPL', saved({ lastClose: 1000 }), prices())).toEqual({
      missing: 'The second opinion of Dec 24, 2026 is not shown. It was made at a price of 1,000.00, which does not fit the prices here. That happens when a stock splits.',
    });
  });

  it.each([['3 for 2', 150], ['5 for 4', 125], ['21 for 20', 105], ['1 for 10', 10]])('is found by the price of its own day: %s', (_label, lastClose) => {
    // Whatever the price did since: up 8%, level, or down by a third.
    for (const newest of [108, 100, 67]) {
      expect(secondOpinionView('AAPL', saved({ lastClose }), prices({}, newest))).toHaveProperty('missing');
    }
  });

  it('is not seen in a real rise or fall, or in a close corrected by a few cents', () => {
    for (const newest of [55, 71, 145, 210]) {
      expect(secondOpinionView('AAPL', saved(), prices({ '2026-12-28': newest }, newest))).toHaveProperty('opinion');
    }
    expect(secondOpinionView('AAPL', saved({ lastClose: 100.4 }), prices())).toHaveProperty('opinion');
  });

  // A page left open since the morning: the job has saved a newer day than the page's prices end at.
  it('is judged by the newest price while the page has no close for its day', () => {
    const newer = (lastClose) => secondOpinionView('AAPL', saved({ asOf: '2026-12-29', lastClose }), prices());
    expect(newer(112)).toHaveProperty('opinion');
    expect(newer(206)).toHaveProperty('missing'); // 2 for 1
    expect(secondOpinionView('AAPL', saved({ lastClose: 206 }), { lastClose: 103 })).toHaveProperty('missing');
  });
});

describe('its points on the chart', () => {
  const opinion = { asOf: '2026-12-24', lastClose: 100, points: POINTS };

  it('are all there on daily charts and none on intraday ones', () => {
    expect(opinionForInterval(opinion, [], '1d')).toEqual(opinion);
    expect(opinionForInterval(opinion, [], '5m').points).toEqual([]);
  });

  it('share the dates of the main forecast on weekly and monthly charts, so the time axis gets no extra steps', () => {
    const forecast = [{ date: POINTS[20].date }, { date: POINTS[41].date }, { date: POINTS[59].date }];
    expect(opinionForInterval(opinion, forecast, '1mo').points).toEqual([POINTS[20], POINTS[41], POINTS[59]]);
  });

  it('end on the last day of the second opinion, as the card does, when the main forecast is from another day', () => {
    // Made a day later than the second opinion, so every fifth day is another day.
    const forecast = [{ date: POINTS[5].date }, { date: POINTS[10].date }, { date: '2027-04-01' }];
    expect(opinionForInterval(opinion, forecast, '1wk').points).toEqual([POINTS[5], POINTS[10], POINTS[59]]);
  });

  it('are thinned on their own when there is no main forecast', () => {
    expect(opinionForInterval(opinion, [], '1wk').points).toHaveLength(12);
    expect(opinionForInterval(opinion, [], '1mo').points).toEqual([POINTS[20], POINTS[41], POINTS[59]]);
  });

  it('are nothing without an opinion', () => {
    expect(opinionForInterval(null, [], '1d')).toBeNull();
    expect(opinionForInterval(undefined, [], '1d')).toBeNull();
  });
});

describe('the request', () => {
  it('names the symbol, is signed in and can be cancelled', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(saved()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { signal } = new AbortController();
    expect(await getSecondOpinion('^GSPC', { signal, token: 'made-up' })).toEqual(saved());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/analytics/second-opinion?symbol=%5EGSPC');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ signal, headers: { Authorization: 'Bearer made-up' } });
  });
});
