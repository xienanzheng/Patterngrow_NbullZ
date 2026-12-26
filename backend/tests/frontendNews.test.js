import { describe, expect, it } from 'vitest';
import { newsView } from '../../frontend/src/utils/news.js';

const item = (change = {}) => ({ title: 'Apple opens an office', url: 'https://example.com/a', publishedAt: '2026-12-24T15:00:00.000Z', source: 'Reuters', ...change });
const view = (answer) => newsView({ request: 'AAPL 0', status: 'ok', ...answer }, 'AAPL 0');

describe('news panel', () => {
  it('tells loading, empty and unavailable apart', () => {
    expect(newsView(null, 'AAPL 0').status).toBe('loading');
    expect(view({ status: 'empty', news: [] }).status).toBe('empty');
    expect(view({ status: 'unavailable', news: [] }).status).toBe('unavailable');
    expect(view({ status: undefined, failed: true }).status).toBe('unavailable');
  });

  it('never shows the headlines of another stock or of the try before', () => {
    const old = { request: 'MSFT 0', status: 'ok', news: [item()] };
    expect(newsView(old, 'AAPL 0')).toEqual({ status: 'loading', items: [], span: '' });
  });

  it('says how many headlines there are and from which days', () => {
    expect(view({ news: [item(), item({ publishedAt: '2026-12-21T15:00:00.000Z' })] }).span).toBe('2 headlines, Dec 21 to Dec 24');
    expect(view({ news: [item()] }).span).toBe('1 headline, Dec 24');
  });

  it('keeps a headline whose link is missing or unsafe, as plain text', () => {
    const { items } = view({ news: [item({ url: null }), item({ url: 'javascript:alert(1)' }), item({ url: 'data:text/html,x' }), item()] });
    expect(items.map(({ url }) => url)).toEqual([null, null, null, 'https://example.com/a']);
    expect(items[0].title).toBe('Apple opens an office');
  });

  it('gives two headlines without a link different keys', () => {
    const { items } = view({ news: [item({ url: null }), item({ url: null })] });
    expect(new Set(items.map(({ key }) => key)).size).toBe(2);
  });
});
