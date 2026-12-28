/** What `promise` gives, or `otherwise` when that takes longer than `ms`. */
export function within(ms, promise, otherwise) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, ms, otherwise); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export const QUERY_LIMIT_MS = 5_000;

/** What `query` gives, or an error when the database takes longer than QUERY_LIMIT_MS. */
export async function queryInTime(query) {
  const answer = await within(QUERY_LIMIT_MS, query, null);
  if (!answer) throw new Error('no answer in time');
  return answer;
}
