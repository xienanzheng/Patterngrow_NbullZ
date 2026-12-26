/**
 * Small in-process cache for provider answers. Simultaneous calls for one key
 * share a single request, a rejected load is never kept, and the oldest entry
 * is dropped once `maxEntries` is reached.
 */
export function createRequestCache({ maxEntries = 200 } = {}) {
  const entries = new Map();
  const pending = new Map();

  return function cached(key, load, ttlMsFor) {
    const hit = entries.get(key);
    if (hit && Date.now() < hit.expiresAt) return Promise.resolve(hit.value);
    if (!pending.has(key)) {
      const task = (async () => {
        const value = await load();
        entries.delete(key);
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
        entries.set(key, { value, expiresAt: Date.now() + ttlMsFor(value) });
        return value;
      })().finally(() => pending.delete(key));
      pending.set(key, task);
    }
    return pending.get(key);
  };
}
