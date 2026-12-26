/** What `promise` gives, or `otherwise` when that takes longer than `ms`. */
export function within(ms, promise, otherwise) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, ms, otherwise); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
