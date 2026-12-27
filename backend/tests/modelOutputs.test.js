import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { getNewsSentiment, getSecondOpinion } from '../utils/modelOutputs.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const POINTS = [
  { date: '2026-12-28', value: 101, lower: 96, upper: 106 },
  { date: '2026-12-29', value: 102, lower: 95, upper: 109 },
];
const SPAN = { first_headline: '2026-12-23T14:00:00+00:00', last_headline: '2026-12-24T18:30:00+00:00' };
const forecast = (as_of, change = {}) => ({ symbol: 'BRK-B', as_of, model: 'timesfm-2.5', last_close: 100, points: POINTS, ...change });
const news = (as_of, change = {}) => ({ symbol: 'BRK-B', as_of, sentiment: 0.4321, article_count: 8, ...SPAN, ...change });

let tables;
let selected;
let failure;
beforeEach(() => {
  tables = { model_forecasts: [], news_sentiment: [], watchlists: [{ user_id: 'owner', symbol: 'BRK.B' }, { user_id: 'owner', symbol: 'AAPL' }] };
  selected = {};
  failure = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async (token) => ({ data: { user: { id: token } }, error: null }));
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in tests'));
  // Answers like the database: filters, sorts and only then limits.
  vi.spyOn(supabaseAdmin, 'from').mockImplementation((name) => {
    let rows = [...tables[name]];
    const query = {
      select: (columns) => { selected[name] = columns; return query; },
      eq: (column, value) => { rows = rows.filter((row) => row[column] === value); return query; },
      match: (values) => { rows = rows.filter((row) => Object.entries(values).every(([column, value]) => row[column] === value)); return query; },
      order: (column, { ascending }) => { rows.sort((a, b) => (ascending ? 1 : -1) * a[column].localeCompare(b[column])); return query; },
      limit: (count) => { rows = rows.slice(0, count); return query; },
      abortSignal: async () => failure?.() ?? { data: rows, error: null },
    };
    return query;
  });
});
afterEach(() => vi.restoreAllMocks());

// Thursday 24 December 2026. The next sessions are the 28th, 29th, 30th, 31st and Monday 4 January.
const AS_OF = '2026-12-24';
const FIFTH_SESSION = new Date('2027-01-05T04:30:00Z'); // still 23:30 on 4 January in New York
const SIXTH_SESSION = new Date('2027-01-05T05:30:00Z');

describe('second opinion', () => {
  it('is the newest TimesFM forecast of the symbol', async () => {
    tables.model_forecasts = [
      forecast('2026-12-23', { last_close: 99 }), forecast(AS_OF), forecast('2026-12-31', { model: 'another' }), forecast('2026-12-31', { symbol: 'AAPL' }),
    ];
    expect(await getSecondOpinion('BRK-B', FIFTH_SESSION)).toEqual({
      symbol: 'BRK-B', status: 'ok', model: 'timesfm-2.5', asOf: AS_OF, lastClose: 100, points: POINTS,
    });
  });

  it('is stale once its prices are more than five trading days old', async () => {
    tables.model_forecasts = [forecast(AS_OF)];
    expect((await getSecondOpinion('BRK-B', FIFTH_SESSION)).status).toBe('ok');
    expect(await getSecondOpinion('BRK-B', SIXTH_SESSION)).toMatchObject({ status: 'stale', asOf: AS_OF, points: POINTS });
  });

  it.each([
    // Five sessions after Friday the 11th end on Friday the 18th, and the sixth is Monday the 21st.
    ['a weekend', '2026-12-11', ['2026-12-18', '2026-12-19', '2026-12-20'], '2026-12-21'],
    // The 18th, 21st, 22nd, 23rd and 24th are five. Christmas Day is a Friday, so the sixth is Monday the 28th.
    ['a holiday and a weekend', '2026-12-17', ['2026-12-24', '2026-12-25', '2026-12-27'], '2026-12-28'],
  ])('does not grow older over %s', async (_label, asOf, still, tooLate) => {
    tables.model_forecasts = [forecast(asOf)];
    tables.news_sentiment = [news(asOf)];
    const statuses = async (day) => {
      const noon = new Date(`${day}T17:00:00Z`);
      return [(await getSecondOpinion('BRK-B', noon)).status, (await getNewsSentiment('BRK-B', noon)).status];
    };
    for (const day of still) expect(await statuses(day)).toEqual(['ok', 'ok']);
    expect(await statuses(tooLate)).toEqual(['stale', 'stale']);
  });

  it('is missing for a symbol the job has not done', async () => {
    expect(await getSecondOpinion('BRK-B', FIFTH_SESSION)).toEqual({
      symbol: 'BRK-B', status: 'missing', model: 'timesfm-2.5', asOf: null, lastClose: null, points: [],
    });
  });
});

describe('news sentiment', () => {
  it('is the newest score of the symbol with its number of headlines', async () => {
    tables.news_sentiment = [news('2026-12-23', { sentiment: -1 }), news(AS_OF), news('2026-12-31', { symbol: 'AAPL' })];
    expect(await getNewsSentiment('BRK-B', FIFTH_SESSION)).toEqual({
      symbol: 'BRK-B', status: 'ok', sentiment: 0.4321, articleCount: 8, asOf: AS_OF,
      headlinesFrom: SPAN.first_headline, headlinesTo: SPAN.last_headline,
    });
  });

  it('keeps its score when the table is from before the headline dates', async () => {
    tables.news_sentiment = [news(AS_OF, { first_headline: undefined, last_headline: undefined })];
    expect(await getNewsSentiment('BRK-B', FIFTH_SESSION)).toMatchObject({ status: 'ok', articleCount: 8, headlinesFrom: null, headlinesTo: null });
    expect(selected.news_sentiment).toBe('*'); // naming a column that is not there would fail the whole read
  });

  it('keeps a score of exactly 0', async () => {
    tables.news_sentiment = [news(AS_OF, { sentiment: 0 })];
    expect(await getNewsSentiment('BRK-B', FIFTH_SESSION)).toMatchObject({ status: 'ok', sentiment: 0 });
  });

  it('has no score from fewer than three headlines', async () => {
    tables.news_sentiment = [news(AS_OF, { sentiment: null, article_count: 2 })];
    expect(await getNewsSentiment('BRK-B', FIFTH_SESSION)).toMatchObject({ status: 'not_enough', sentiment: null, articleCount: 2 });
  });

  it('is stale after five trading days, with or without a score', async () => {
    for (const sentiment of [0.4, null]) {
      tables.news_sentiment = [news(AS_OF, { sentiment })];
      expect(await getNewsSentiment('BRK-B', SIXTH_SESSION)).toMatchObject({ status: 'stale', asOf: AS_OF });
    }
  });

  it('is missing for a symbol the job has not done', async () => {
    expect(await getNewsSentiment('BRK-B', FIFTH_SESSION)).toEqual({
      symbol: 'BRK-B', status: 'missing', sentiment: null, articleCount: null, asOf: null, headlinesFrom: null, headlinesTo: null,
    });
  });
});

describe('the two routes', () => {
  const ask = (path, user = 'owner') => {
    const asked = request(app).get(`/api/analytics/${path}`);
    return user ? asked.set('Authorization', `Bearer ${user}`) : asked;
  };

  // The job works for every watchlist, so an answer would tell which tickers somebody follows.
  it('answer only the person who follows the stock', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIFTH_SESSION });
    try {
      tables.model_forecasts = [forecast(AS_OF)];
      tables.news_sentiment = [news(AS_OF)];
      for (const path of ['second-opinion?symbol=brk.b', 'news-sentiment?symbol=brk.b']) {
        expect((await ask(path, null)).status).toBe(401);
        expect((await ask(path)).body).toMatchObject({ symbol: 'BRK-B', status: 'ok', asOf: AS_OF });
        const other = await ask(path, 'somebody');
        expect(other.body).toMatchObject({ symbol: 'BRK-B', status: 'missing', asOf: null });
        // The same as for a stock the job has not done.
        expect(other.body).toEqual({ ...(await ask(path.replace('brk.b', 'MSFT'))).body, symbol: 'BRK-B' });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['the table does not exist', () => ({ data: null, error: { code: '42P01', message: 'relation missing at secret-host' } })],
    ['the database does not answer', () => { throw new Error('timeout at secret-host'); }],
  ])('answer "missing" when %s', async (_label, answer) => {
    failure = answer;
    for (const path of ['second-opinion', 'news-sentiment']) {
      const response = await ask(`${path}?symbol=brk.b`);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ symbol: 'BRK-B', status: 'missing' });
      expect(response.text + JSON.stringify(console.warn.mock.calls)).not.toContain('secret-host');
    }
  });

  it('answer "missing" on a server without a database', async () => {
    vi.resetModules();
    vi.doMock('../utils/supabaseClient.js', () => ({ supabaseAdmin: null }));
    const reader = await import('../utils/modelOutputs.js');
    vi.doUnmock('../utils/supabaseClient.js');
    expect((await reader.getSecondOpinion('AAPL')).status).toBe('missing');
    expect((await reader.getNewsSentiment('AAPL')).status).toBe('missing');
  });

  it.each(['', '?symbol=', '?symbol=not%20a%20ticker'])('refuse a missing or impossible symbol (%s)', async (query) => {
    for (const path of ['second-opinion', 'news-sentiment']) {
      expect((await ask(`${path}${query}`)).status).toBe(400);
    }
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});
