import { describe, expect, it } from 'vitest';
import { comparisonView, lastClose, overviewNote, savedViewName } from '../../frontend/src/utils/researchText.js';

describe('the price at the top of the research page', () => {
  it('comes from the last two daily bars', () => {
    const history = [{ close: 100 }, { close: 102 }, { close: 101 }];
    expect(lastClose(history)).toEqual({ regularMarketPrice: 101, regularMarketPreviousClose: 102 });
  });

  it('has no change on the first day of a new stock or next to a bar without a price (MR-13)', () => {
    expect(lastClose([{ close: 31 }])).toEqual({ regularMarketPrice: 31, regularMarketPreviousClose: null });
    expect(lastClose([{ close: 100 }, { close: null }, { close: 101 }]).regularMarketPreviousClose).toBeNull();
    expect(lastClose([])).toEqual({ regularMarketPrice: null, regularMarketPreviousClose: null });
  });
});

describe('the market overview', () => {
  const day = (date, symbols) => ({ date, symbols });

  it('names the day once when all funds share it', () => {
    expect(overviewNote({ sessionDates: [day('2026-12-24', ['SPY', 'QQQ'])], unverifiedSessionSymbols: [] }))
      .toBe('Prices of Dec 24, 2026.');
  });

  it('says which fund is from another day', () => {
    expect(overviewNote({ sessionDates: [day('2026-12-23', ['USO']), day('2026-12-24', ['SPY', 'QQQ'])], unverifiedSessionSymbols: ['GLD'] }))
      .toBe('Prices are not all of the same day. Dec 23, 2026: USO. Dec 24, 2026: SPY, QQQ. Day not known: GLD.');
  });
});

describe('a comparison of two symbols', () => {
  const answer = (change = {}) => ({
    symbol: 'RY.TO', benchmark: 'SPY',
    comparison: {
      metrics: { symbolReturnPct: 12, benchmarkReturnPct: 10, relativePerformancePp: 2, correlation: 0.412, beta: 0.7, trackingErrorPct: 9.1 },
      sample: { commonSessions: 250, pairedReturns: 240, startDate: '2025-12-29', endDate: '2026-12-24' },
      metadata: { symbolCurrency: 'USD', benchmarkCurrency: 'USD', currencyMatch: true },
      quality: { status: 'ok', truncated: false },
      ...change,
    },
  });

  it('names both and the days they share', () => {
    expect(comparisonView(answer())).toMatchObject({ title: 'RY.TO and SPY, Dec 29, 2025 to Dec 24, 2026', missing: null, notes: ['They share 250 trading days.'] });
  });

  it('says once that two currencies are not converted', () => {
    const { notes } = comparisonView(answer({ metadata: { symbolCurrency: 'CAD', benchmarkCurrency: 'USD', currencyMatch: false } }));
    expect(notes).toEqual(['They share 250 trading days.', 'RY.TO is in CAD and SPY in USD. Changes in the exchange rate are not part of this.']);
    expect(comparisonView(answer({ metadata: { currencyMatch: null } })).notes[1]).toBe('The currency of one of the two is not known, so exchange rates may distort this.');
  });

  it('explains blank statistics after a short shared history', () => {
    const { notes } = comparisonView(answer({ sample: { commonSessions: 12, pairedReturns: 11, startDate: '2026-12-09', endDate: '2026-12-24' } }));
    expect(notes).toContain('Correlation, beta and tracking error need 20 shared daily changes; there are 11.');
  });

  it('draws from the first shared day, not from before a new stock was listed', () => {
    const series = [{ date: '2025-12-26', symbolIndex: null, benchmarkIndex: null }, { date: '2025-12-29', symbolIndex: 100, benchmarkIndex: 100 }, { date: '2025-12-30', symbolIndex: null, benchmarkIndex: 101 }];
    expect(comparisonView(answer({ series })).rows).toEqual(series.slice(1));
  });

  it('has nothing to draw when no day is shared', () => {
    expect(comparisonView(answer({ sample: { commonSessions: 0, pairedReturns: 0, startDate: null, endDate: null }, quality: { status: 'unavailable' } })))
      .toMatchObject({ title: 'RY.TO and SPY', missing: 'RY.TO and SPY have no trading day in common in this period.' });
  });
});

describe('a saved view', () => {
  it('is named after what it opens', () => {
    expect(savedViewName({ symbol: 'AAPL', benchmark: 'SPY', range: '1y', view: 'price' })).toBe('AAPL, 1Y, price');
    expect(savedViewName({ symbol: 'AAPL', benchmark: 'QQQ', range: '6mo', view: 'compare' })).toBe('AAPL and QQQ, 6M, compare');
    expect(savedViewName({ symbol: 'AAPL', benchmark: 'QQQ', range: '6mo', view: 'fundamentals' })).toBe('AAPL, company figures');
  });
});
