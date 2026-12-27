import { describe, expect, it } from 'vitest';
import { newsScoreView, withNews } from '../../frontend/src/utils/newsAdjustment.js';

const saved = (change = {}) => ({
  symbol: 'AAPL', status: 'ok', sentiment: 0.4, articleCount: 8, asOf: '2026-12-24',
  headlinesFrom: '2026-12-22T17:00:00+00:00', headlinesTo: '2026-12-24T17:00:00+00:00', ...change,
});

describe('the score with news', () => {
  it('moves by at most a tenth and stays between −1 and +1', () => {
    expect(withNews(0.23, 0.4)).toBe(0.27);
    expect(withNews(0.4, -1)).toBe(0.3);
    expect(withNews(0.98, 1)).toBe(1);
    expect(withNews(-0.98, -1)).toBe(-1);
    expect(withNews(0.1234, 0.0001)).toBe(0.123);
  });

  it('does not exist without a score or without news', () => {
    expect(withNews(null, 0.4)).toBeNull();
    expect(withNews(0.2, null)).toBeNull();
  });
});

describe('the line under the score', () => {
  it('says how many headlines it covers and when they are from', () => {
    expect(newsScoreView(0.23, saved())).toEqual({ score: 0.27, change: 0.04, headlines: '8 headlines, Dec 22 to Dec 24' });
  });

  it('names one day once, because 20 headlines can all be from one day', () => {
    expect(newsScoreView(0.23, saved({ articleCount: 20, headlinesFrom: '2026-12-24T16:00:00+00:00' })).headlines).toBe('20 headlines, Dec 24');
  });

  it('gives the week it looked at when the exact days were not saved', () => {
    expect(newsScoreView(0.23, saved({ headlinesFrom: null, headlinesTo: null })).headlines).toBe('8 headlines from the week to Dec 24, 2026');
  });

  it('gives a reason instead of a number', () => {
    expect(newsScoreView(0.23, saved({ status: 'not_enough', sentiment: null, articleCount: 2 }))).toEqual({ missing: 'No news score: it needs 3 headlines in a week and there were 2.' });
    expect(newsScoreView(0.23, saved({ status: 'stale' }))).toEqual({ missing: 'No news score: the last one is from Dec 24, 2026.' });
  });

  // The server also answers 'missing' when it cannot read its table, so the line does not say why.
  it('says so when there is no news score', () => {
    const none = { missing: 'No news score for this stock right now.' };
    expect(newsScoreView(0.23, saved({ status: 'missing', sentiment: null, articleCount: null, asOf: null }))).toEqual(none);
    expect(newsScoreView(0.23, saved({ sentiment: null }))).toEqual(none);
  });

  it('is left out while the answer is on its way, and without a score', () => {
    expect(newsScoreView(0.23, undefined)).toBeNull();
    expect(newsScoreView(null, saved())).toBeNull();
    expect(newsScoreView(null, saved({ status: 'missing', sentiment: null }))).toBeNull();
  });
});
