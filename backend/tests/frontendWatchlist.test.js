import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SORT, mergeWatchlist, nextSort, scanNote, sortWatchlist,
} from '../../frontend/src/utils/watchlist.js';

const saved = [{ id: 1, symbol: 'AAPL' }, { id: 2, symbol: 'FBOOK' }, { id: 3, symbol: 'NEWCO' }, { id: 4, symbol: 'RY.TO' }];
const quotes = {
  fetchedAt: '2026-12-26T19:05:00.000Z',
  rows: [
    { symbol: 'AAPL', price: 257.24, changePercent: -0.9, currency: 'USD', asOf: '2026-12-24T14:30:00.000Z', status: 'ok' },
    { symbol: 'FBOOK', price: null, changePercent: null, currency: null, asOf: null, status: 'not_found' },
    { symbol: 'NEWCO', price: 31.4, changePercent: 1.2, currency: 'USD', asOf: '2026-12-24T14:30:00.000Z', status: 'ok' },
    { symbol: 'RY.TO', price: null, changePercent: null, currency: null, asOf: null, status: 'unavailable' },
  ],
};
const scan = {
  scannedAt: '2026-12-26T19:06:00.000Z',
  rows: [
    { symbol: 'AAPL', conviction: { score: 0.4, label: 'Medium Buy', insufficientData: false }, forecastRange: { days: 60, lower: 230.75, upper: 286.95, lowerPercent: -10.298, upperPercent: 11.549 } },
    { symbol: 'NEWCO', conviction: { score: 0, label: 'Neutral', insufficientData: true }, forecastRange: null },
  ],
  notFound: ['FBOOK'],
  skipped: 1,
};
const byName = (rows) => Object.fromEntries(rows.map((row) => [row.symbol, row]));

describe('watchlist rows', () => {
  it('say what is known about each ticker before the prices arrive', () => {
    expect(mergeWatchlist({ saved }).map(({ symbol, status, price }) => [symbol, status, price]))
      .toEqual([['AAPL', 'loading', null], ['FBOOK', 'loading', null], ['NEWCO', 'loading', null], ['RY.TO', 'loading', null]]);
  });

  it('keep a ticker that does not exist apart from one whose price could not be loaded', () => {
    const rows = byName(mergeWatchlist({ saved, quotes }));
    expect(rows.AAPL).toMatchObject({ id: 1, status: 'ok', price: 257.24, changePercent: -0.9, currency: 'USD' });
    expect(rows.FBOOK.status).toBe('not_found');
    expect(rows['RY.TO'].status).toBe('unavailable');
  });

  it('are "unavailable", never "not found", when no price arrived at all', () => {
    expect(mergeWatchlist({ saved, quotes: { failed: true } }).map((row) => row.status)).toEqual(Array(4).fill('unavailable'));
    expect(mergeWatchlist({ saved: [{ id: 9, symbol: 'MSFT' }], quotes })[0].status).toBe('unavailable');
  });

  it('are loading for a ticker added since the last prices, while they are asked for again', () => {
    const rows = mergeWatchlist({ saved: [...saved, { id: 9, symbol: 'MSFT' }], quotes, pricing: true });
    expect(rows.map(({ symbol, status }) => [symbol, status])).toEqual([
      ['AAPL', 'ok'], ['FBOOK', 'not_found'], ['NEWCO', 'ok'], ['RY.TO', 'unavailable'], ['MSFT', 'loading'],
    ]);
  });

  it('show a withheld score as missing history, never as 0 or Neutral', () => {
    const rows = byName(mergeWatchlist({ saved, quotes, scan }));
    expect(rows.AAPL).toMatchObject({ score: 0.4, scoreText: 'Medium Buy' });
    expect(rows.NEWCO).toMatchObject({ score: null, scoreText: 'Not enough history' });
    expect(rows['RY.TO']).toMatchObject({ score: null, scoreText: 'Not checked' });
    expect(rows.FBOOK).toMatchObject({ score: null, scoreText: '' });
  });

  it('give the 80% range as a loss and a gain from the last price', () => {
    const rows = byName(mergeWatchlist({ saved, quotes, scan }));
    expect(rows.AAPL.range).toBe('−10.3%\u00a0to +11.5%'); // on a phone each end has a line of its own
    expect(rows.NEWCO.range).toBe('Not enough history');
    expect([rows['RY.TO'].range, rows.FBOOK.range, mergeWatchlist({ saved, quotes })[0].range]).toEqual(['', '', '']);
  });

  it('say when a stock has a score and no range, which needs more days', () => {
    const young = { ...scan, rows: [{ ...scan.rows[0], forecastRange: null }] };
    expect(byName(mergeWatchlist({ saved, quotes, scan: young })).AAPL).toMatchObject({ score: 0.4, range: 'Not enough history' });
  });
});

describe('watchlist order', () => {
  const rows = [
    { symbol: 'MSFT', changePercent: 0.5, score: null }, { symbol: 'AAPL', changePercent: -0.9, score: 0.4 },
    { symbol: 'FBOOK', changePercent: null, score: null }, { symbol: 'LLY', changePercent: 2.1, score: -0.2 },
  ];
  const names = (sort) => sortWatchlist(rows, sort).map((row) => row.symbol).join(' ');

  it('is by name at first', () => {
    expect(names(DEFAULT_SORT)).toBe('AAPL FBOOK LLY MSFT');
    expect(names({ key: 'name', descending: true })).toBe('MSFT LLY FBOOK AAPL');
  });

  it('keeps rows without a value last in both directions', () => {
    expect(names({ key: 'change', descending: true })).toBe('LLY MSFT AAPL FBOOK');
    expect(names({ key: 'change', descending: false })).toBe('AAPL MSFT LLY FBOOK');
    expect(names({ key: 'score', descending: true })).toBe('AAPL LLY FBOOK MSFT');
  });

  it('starts numbers with the highest and turns around on the second press', () => {
    const first = nextSort(DEFAULT_SORT, 'change');
    expect(first).toEqual({ key: 'change', descending: true });
    expect(nextSort(first, 'change')).toEqual({ key: 'change', descending: false });
    expect(nextSort(first, 'name')).toEqual({ key: 'name', descending: false });
  });
});

describe('what a comparison of scores covers', () => {
  it('counts the stocks without a score and those left out', () => {
    expect(scanNote(scan)).toMatch(/^Scores calculated Dec 26, .+ from one year of daily prices\. The 80% range is for the price in 60 trading days\. 1 ticker could not be checked\.$/);
    expect(scanNote({ ...scan, skipped: 0, omitted: 5 })).toMatch(/trading days\. Only the 60 added last were checked; 5 were left out\.$/);
    expect(scanNote({ ...scan, skipped: 2 })).toContain('2 tickers could not be checked.');
  });
});
