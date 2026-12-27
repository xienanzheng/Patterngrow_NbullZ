import { within } from './within.js';

/** `Promise.all(items.map(task))`, but with at most `limit` tasks running at once. */
export async function mapWithLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

/** The same, but every item that is not done after `ms` in all becomes `late(item)`. */
export function mapWithin(ms, items, limit, task, late) {
  const end = Date.now() + ms;
  return mapWithLimit(items, limit, (item) => {
    const left = end - Date.now();
    return left > 0 ? within(left, task(item), late(item)) : late(item);
  });
}
