import { createRequestCache } from './requestCache.js';

const FEED_URL = 'https://feeds.finance.yahoo.com/rss/2.0/headline';
const MAX_ARTICLES = 20;
const CACHE_TTL_MS = 15 * 60_000;
const FAILURE_TTL_MS = 60_000;

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  cent: '¢', pound: '£', yen: '¥', euro: '€', copy: '©', reg: '®', trade: '™',
};

function decodeEntities(value) {
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]\w*));/gi, (match, hex, decimal, name) => {
    if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : match;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

const escapeXml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The character data of one element, or null when it is absent. */
function elementText(item, name) {
  const match = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : null;
}

// Feed text is HTML inside XML: the XML layer is already decoded here, so drop
// the tags first and only then decode what is left into plain text.
function plainText(html) {
  if (!html) return null;
  const withoutTags = html.replace(/<\/?([a-z!][\w-]*)[^<>]*>/gi, (_tag, name) => (
    /^(?:p|br|div|li|h[1-6])$/i.test(name) ? ' ' : ''
  ));
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim() || null;
}

function safeUrl(value) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
}

/**
 * Headlines as plain text, newest first. An unsafe link is dropped but its
 * headline stays; an item without a title or a readable date is dropped.
 */
export function parseNewsFeed(xml) {
  const flat = xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_section, content) => escapeXml(content));
  const seen = new Set();
  return [...flat.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)]
    .map(([, item]) => {
      const url = safeUrl(elementText(item, 'link'));
      return {
        title: plainText(elementText(item, 'title')),
        url: url?.href ?? null,
        publishedAt: Date.parse(elementText(item, 'pubDate')),
        source: plainText(elementText(item, 'source')) ?? url?.hostname.replace(/^www\./, '') ?? null,
        summary: plainText(elementText(item, 'description')),
      };
    })
    .filter((article) => article.title && Number.isFinite(article.publishedAt))
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .filter(({ url }) => !url || (!seen.has(url) && seen.add(url)))
    .map((article) => ({ ...article, publishedAt: new Date(article.publishedAt).toISOString() }));
}

async function loadNews(symbol) {
  try {
    const url = new URL(FEED_URL);
    url.search = new URLSearchParams({ s: symbol, region: 'US', lang: 'en-US' });
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = await response.text();
    const news = parseNewsFeed(xml).slice(0, MAX_ARTICLES);
    // Only a real feed without items means "no news". A consent page or a changed format is a failure.
    if (!news.length && (!/<rss[\s>]/i.test(xml) || /<item[\s>]/i.test(xml))) throw new Error('unreadable feed');
    return { status: news.length ? 'ok' : 'empty', fetchedAt: new Date().toISOString(), news };
  } catch (error) {
    console.warn('News unavailable for', symbol, error.message);
    return { status: 'unavailable', fetchedAt: null, news: [] };
  }
}

const cached = createRequestCache();

/** Never rejects: a failed request is `status: 'unavailable'`. Expects a normalised symbol. */
export function getNews(symbol) {
  return cached(symbol, () => loadNews(symbol), ({ status }) => (status === 'unavailable' ? FAILURE_TTL_MS : CACHE_TTL_MS));
}
