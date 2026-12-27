import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../utils/rateLimits.js', () => {
  const pass = (_req, _res, next) => next();
  return { publicLimiter: pass, chatLimiter: pass, evaluateLimiter: pass, insightsLimiter: pass };
});

const quote = (symbol, quoteType, fields = {}) => ({
  symbol, quoteType, shortname: `${symbol} short`, longname: `${symbol} long`, exchDisp: 'NASDAQ', exchange: 'NMS', ...fields,
});
const answer = (quotes) => new Response(JSON.stringify({ quotes }));

let app;
let fetchMock;

beforeEach(async () => {
  // Each test gets its own empty search cache.
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T15:00:00.000Z'));
  fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external request'));
  app = express();
  app.use('/api/analytics', (await import('../routes/analytics.js')).default);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const search = (q) => request(app).get('/api/analytics/search').query({ q });

describe('GET /api/analytics/search', () => {
  it('maps stocks, ETFs, indices and crypto and drops every other instrument', async () => {
    fetchMock.mockResolvedValueOnce(answer([
      quote('AAPL', 'EQUITY', { longname: 'Apple Inc.' }),
      quote('SAAPL=F', 'FUTURE'),
      quote('QQQ', 'ETF', { longname: undefined, exchDisp: undefined }),
      quote('AAPL270115C00100000', 'OPTION'),
      quote('^GSPC', 'INDEX', { longname: undefined, shortname: undefined, exchDisp: undefined, exchange: undefined }),
      quote('BTC-USD', 'CRYPTOCURRENCY'),
      quote('VFIAX', 'MUTUALFUND'),
      quote('EURUSD=X', 'CURRENCY'),
      { quoteType: 'EQUITY', shortname: 'No ticker' },
      quote('M&M.NS', 'EQUITY'), // the price routes reject this character
    ]));

    const response = await search(' apple ');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      query: 'apple',
      results: [
        { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', type: 'Stock' },
        { symbol: 'QQQ', name: 'QQQ short', exchange: 'NMS', type: 'ETF' },
        { symbol: '^GSPC', name: null, exchange: null, type: 'Index' },
        { symbol: 'BTC-USD', name: 'BTC-USD long', exchange: 'NASDAQ', type: 'Crypto' },
      ],
    });
    const url = fetchMock.mock.calls[0][0];
    expect(url.pathname).toBe('/v1/finance/search');
    expect(url.searchParams.get('newsCount')).toBe('0');
  });

  it('returns at most eight results', async () => {
    fetchMock.mockResolvedValueOnce(answer(Array.from({ length: 12 }, (_, i) => quote(`T${i}`, 'EQUITY'))));
    const { body } = await search('tech');
    expect(body.results.map((row) => row.symbol)).toEqual(['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
  });

  it('has no results for text Yahoo rejects as a search', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ finance: { error: { code: 'Bad Request' } } }), { status: 400 }));
    const response = await search('<b>');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ query: '<b>', results: [] });
  });

  it('searches a share class the way Yahoo writes it', async () => {
    fetchMock.mockResolvedValueOnce(answer([quote('BRK-B', 'EQUITY')]));
    const { body } = await search('brk.b');
    expect(fetchMock.mock.calls[0][0].searchParams.get('q')).toBe('BRK-B');
    expect(body.query).toBe('brk.b');
  });

  it.each([
    ['missing', ''],
    ['empty', '?q='],
    ['blank', '?q=%20%20'],
    ['longer than 50 characters', `?q=${'a'.repeat(51)}`],
    ['repeated', '?q=apple&q=tesla'],
  ])('answers 400 for a %s query without asking Yahoo', async (_label, query) => {
    const response = await request(app).get(`/api/analytics/search${query}`);
    expect(response.status).toBe(400);
    expect(response.body.error).toBeTypeOf('string');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts exactly 50 characters', async () => {
    fetchMock.mockResolvedValueOnce(answer([]));
    const response = await search('a'.repeat(50));
    expect(response.status).toBe(200);
    expect(response.body.results).toEqual([]);
  });

  it('reuses an answer for ten minutes, whatever its capitals or spacing', async () => {
    fetchMock.mockImplementation(async () => answer([quote('AAPL', 'EQUITY')]));
    const first = await search('Apple');
    vi.setSystemTime(Date.now() + 10 * 60_000 - 1);
    const second = await search(' aPPLE ');
    expect(second.body.results).toEqual(first.body.results);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 1);
    await search('apple');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports provider trouble instead of an empty list, and does not remember it', async () => {
    fetchMock.mockResolvedValueOnce(new Response('private upstream detail', { status: 500 }));
    const failed = await search('apple');
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('PROVIDER_UNAVAILABLE');
    expect(failed.body.results).toBeUndefined();
    expect(failed.text).not.toContain('private upstream detail');

    // A 200 without a result list is a changed format, not "no matches".
    fetchMock.mockResolvedValueOnce(new Response('{}'));
    expect((await search('apple')).status).toBe(503);

    fetchMock.mockResolvedValueOnce(answer([quote('AAPL', 'EQUITY')]));
    expect((await search('apple')).body.results).toHaveLength(1);
  });
});
