import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../utils/rateLimits.js', () => {
  const pass = (_req, _res, next) => next();
  return { publicLimiter: pass, chatLimiter: pass, evaluateLimiter: pass, insightsLimiter: pass };
});

const item = ({ title = 'Apple beats estimates', link = 'https://finance.yahoo.com/news/a.html', date = 'Tue, 01 Dec 2026 14:00:00 +0000', extra = '' } = {}) => `
        <item>
            ${link == null ? '' : `<link>${link}</link>`}
            ${date == null ? '' : `<pubDate>${date}</pubDate>`}
            ${title == null ? '' : `<title>${title}</title>`}
            ${extra}
        </item>`;
// The channel carries its own title and link, as Yahoo's feed does.
const feed = (...items) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<rss version="2.0">
    <channel>
        <image><link>http://finance.yahoo.com/q/h?s=AAPL</link><title>Yahoo! Finance: AAPL News</title></image>
        <title>Yahoo! Finance: AAPL News</title>${items.join('')}
    </channel>
</rss>`;

let parseNewsFeed;
let getNews;
let app;
let fetchMock;

beforeEach(async () => {
  // Each test gets its own empty news cache.
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T15:00:00.000Z'));
  fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external request'));
  ({ parseNewsFeed, getNews } = await import('../utils/news.js'));
  app = express();
  app.use('/api/analytics', (await import('../routes/analytics.js')).default);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('parseNewsFeed', () => {
  it('reads every field of an article and nothing from the channel header', () => {
    expect(parseNewsFeed(feed(item({ extra: '<description>Revenue rose 8%.</description><source url="https://example.com">Reuters</source>' })))).toEqual([{
      title: 'Apple beats estimates',
      url: 'https://finance.yahoo.com/news/a.html',
      publishedAt: '2026-12-01T14:00:00.000Z',
      source: 'Reuters',
      summary: 'Revenue rose 8%.',
    }]);
  });

  it('names the site when the feed gives no source and leaves a missing summary blank', () => {
    const [article] = parseNewsFeed(feed(item({ link: 'https://www.fool.com/investing/a' })));
    expect(article).toMatchObject({ source: 'fool.com', summary: null });
  });

  it.each([
    ['named entities', 'AT&amp;T &quot;beats&quot; &apos;em', 'AT&T "beats" \'em'],
    ['numeric entities', 'Apple&#8217;s &#x201C;best&#x201D; year', 'Apple’s “best” year'],
    ['HTML entities escaped once more for XML', 'S&amp;amp;P 500&amp;nbsp;up &amp;mdash; again', 'S&P 500 up — again'],
    ['CDATA', '<![CDATA[Apple & Google: 5 < 6]]>', 'Apple & Google: 5 < 6'],
    ['HTML inside CDATA', '<![CDATA[<b>Apple</b> <a href="javascript:alert(1)">beats</a><img src=x onerror=alert(1)>]]>', 'Apple beats'],
    ['escaped HTML', '&lt;b&gt;Apple&lt;/b&gt;&lt;br/&gt;beats', 'Apple beats'],
    ['a less-than sign that is not a tag', 'P/E &lt; 10 and growth &gt; 5', 'P/E < 10 and growth > 5'],
    ['line breaks', 'Apple\n      beats', 'Apple beats'],
    ['an entity that does not exist', 'A &bogus; B &#x110000; C', 'A &bogus; B C'],
    ['a name every object has', 'A &constructor; B', 'A &constructor; B'],
    ['a closing item tag inside CDATA', '<![CDATA[Odd </item> headline]]>', 'Odd headline'],
  ])('turns %s into plain text', (_label, title, expected) => {
    expect(parseNewsFeed(feed(item({ title })))[0].title).toBe(expected);
  });

  it('decodes a link without treating it as HTML', () => {
    expect(parseNewsFeed(feed(item({ link: 'https://example.com/a?x=1&amp;y=2' })))[0].url).toBe('https://example.com/a?x=1&y=2');
  });

  it.each([
    'javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'ftp://example.com/a', '/relative', '', null,
  ])('keeps the headline but drops the link %j', (link) => {
    expect(parseNewsFeed(feed(item({ link })))).toEqual([
      { title: 'Apple beats estimates', url: null, publishedAt: '2026-12-01T14:00:00.000Z', source: null, summary: null },
    ]);
  });

  it('drops items without a title or a readable date', () => {
    expect(parseNewsFeed(feed(
      item({ title: null }), item({ title: '&lt;b&gt;&lt;/b&gt;' }), item({ date: null }), item({ date: 'yesterday' }),
    ))).toEqual([]);
  });

  it('sorts newest first and keeps the newest copy of a repeated link', () => {
    const articles = parseNewsFeed(feed(
      item({ title: 'Old', link: 'https://example.com/1', date: 'Mon, 30 Nov 2026 09:00:00 +0000' }),
      item({ title: 'Old, updated', link: 'https://example.com/1', date: 'Tue, 01 Dec 2026 12:00:00 +0000' }),
      // 08:00 in New York is 13:00 UTC, so this is the newest despite the smaller clock time.
      item({ title: 'Newest', link: 'https://example.com/2', date: 'Tue, 01 Dec 2026 08:00:00 -0500' }),
    ));
    expect(articles.map((article) => article.title)).toEqual(['Newest', 'Old, updated']);
  });

  it.each(['', 'not xml', '<rss><channel></channel></rss>', '<item><title>Never closed'])('returns nothing for %j', (xml) => {
    expect(parseNewsFeed(xml)).toEqual([]);
  });
});

describe('getNews', () => {
  it('asks the Yahoo feed for one symbol and reports when it did', async () => {
    fetchMock.mockResolvedValueOnce(new Response(feed(item())));
    const result = await getNews('BRK-B');
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://feeds.finance.yahoo.com/rss/2.0/headline?s=BRK-B&region=US&lang=en-US');
    expect(result).toMatchObject({ status: 'ok', fetchedAt: '2026-12-01T15:00:00.000Z', news: [{ title: 'Apple beats estimates' }] });
  });

  it('returns at most the 20 newest articles', async () => {
    const items = Array.from({ length: 25 }, (_, i) => item({
      title: `Story ${i}`, link: `https://example.com/${i}`, date: new Date(Date.UTC(2026, 10, 1 + i)).toUTCString(),
    }));
    fetchMock.mockResolvedValueOnce(new Response(feed(...items)));
    const { news } = await getNews('AAPL');
    expect(news).toHaveLength(20);
    expect(news[0].title).toBe('Story 24');
  });

  it('remembers news for 15 minutes per symbol', async () => {
    fetchMock.mockImplementation(async () => new Response(feed(item())));
    await getNews('AAPL');
    await getNews('MSFT');
    vi.setSystemTime(Date.now() + 15 * 60_000 - 1);
    expect((await getNews('AAPL')).fetchedAt).toBe('2026-12-01T15:00:00.000Z');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 1);
    expect((await getNews('AAPL')).fetchedAt).toBe('2026-12-01T15:15:00.000Z');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('shares one request between simultaneous callers', async () => {
    fetchMock.mockImplementation(async () => new Response(feed(item())));
    const [a, b] = await Promise.all([getNews('AAPL'), getNews('AAPL')]);
    expect(a).toEqual(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says empty only when the feed itself has no items', async () => {
    fetchMock.mockResolvedValueOnce(new Response(feed()));
    await expect(getNews('AAPL')).resolves.toEqual({ status: 'empty', fetchedAt: '2026-12-01T15:00:00.000Z', news: [] });
  });

  it.each([
    ['an error status', () => Promise.resolve(new Response('private upstream detail', { status: 500 }))],
    ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['a web page instead of a feed', () => Promise.resolve(new Response('<html><body>Consent</body></html>'))],
    ['items it can no longer read', () => Promise.resolve(new Response(feed(item({ date: null }))))],
  ])('says unavailable after %s, and tries again a minute later', async (_label, reply) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockImplementationOnce(reply);
    await expect(getNews('AAPL')).resolves.toEqual({ status: 'unavailable', fetchedAt: null, news: [] });

    fetchMock.mockImplementation(async () => new Response(feed(item())));
    vi.setSystemTime(Date.now() + 60_000 - 1);
    expect((await getNews('AAPL')).status).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 1);
    expect((await getNews('AAPL')).status).toBe('ok');
  });
});

describe('GET /api/analytics/news', () => {
  const PUBLIC_CACHE = 'public, s-maxage=900, stale-while-revalidate=3600';

  it('answers with the contract and lets the edge cache it', async () => {
    fetchMock.mockResolvedValueOnce(new Response(feed(item())));
    const response = await request(app).get('/api/analytics/news').query({ symbol: ' brk.b ' });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe(PUBLIC_CACHE);
    expect(response.body).toEqual({
      symbol: 'BRK-B', status: 'ok', fetchedAt: '2026-12-01T15:00:00.000Z',
      news: [{
        title: 'Apple beats estimates', url: 'https://finance.yahoo.com/news/a.html',
        publishedAt: '2026-12-01T14:00:00.000Z', source: 'finance.yahoo.com', summary: null,
      }],
    });
  });

  it('answers 200 with status unavailable when the feed fails, and is not cached', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response('private upstream detail', { status: 503 }));
    const response = await request(app).get('/api/analytics/news?symbol=AAPL');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ symbol: 'AAPL', status: 'unavailable', fetchedAt: null, news: [] });
  });

  it.each(['', '?symbol=', '?symbol=AAPL%2CMSFT', '?symbol=AAPL&symbol=MSFT'])('answers 400 for %j without asking the feed', async (query) => {
    const response = await request(app).get(`/api/analytics/news${query}`);
    expect(response.status).toBe(400);
    expect(response.headers['cache-control']).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('analytics no longer fetch news', () => {
  it('computes signals without a news request, even with an old Alpha Vantage key set', async () => {
    vi.stubEnv('ALPHA_VANTAGE_KEY', 'old-key');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.resetModules();
    const start = Date.parse('2026-01-02T14:30:00Z') / 1000;
    const closes = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 4) * 5);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({
      chart: { result: [{ timestamp: closes.map((_, i) => start + i * 86_400), indicators: { quote: [{ open: closes, high: closes, low: closes, close: closes }] } }] },
    })));
    const { computeSignals } = await import('../utils/computeSignals.js');
    const payload = await computeSignals('AAPL');
    expect(payload).not.toHaveProperty('news');
    const hosts = new Set(fetchMock.mock.calls.map(([url]) => new URL(url).hostname));
    expect([...hosts]).toEqual(['query1.finance.yahoo.com']);
  });
});
