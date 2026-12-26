const NONE = [];

// The reader's own day, like the times next to the headlines.
const localDay = (value) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** For example "8 headlines, Dec 22 to Dec 24". */
export function headlineSpan(count, from, to) {
  const [first, last] = [from, to].map(localDay);
  return `${count === 1 ? '1 headline' : `${count} headlines`}, ${first === last ? last : `${first} to ${last}`}`;
}

// Headlines come from outside: only a web address may become a link.
const webAddress = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);

/**
 * What the news panel shows. `answer` is the last one received: the reply of /news
 * filed under the `request` it belongs to, with `failed` when there was no reply.
 */
export function newsView(answer, request) {
  if (answer?.request !== request) return { status: 'loading', items: NONE, span: '' };
  const items = (Array.isArray(answer.news) ? answer.news : NONE)
    .filter((item) => item?.title)
    .map((item, index) => ({ ...item, url: webAddress(item.url), key: index }));
  if (!items.length) return { status: answer.failed || answer.status === 'unavailable' ? 'unavailable' : 'empty', items: NONE, span: '' };
  return {
    status: 'ok',
    items,
    span: headlineSpan(items.length, items.at(-1).publishedAt, items[0].publishedAt),
  };
}
