/** For a failure here or in the database. What went wrong is for the log only: it can name tables and columns. */
export function sendServerError(res, error) {
  console.error(`${res.req.method} ${res.req.baseUrl} failed:`, error?.message ?? error);
  return res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
}

/** Separates a bad request, an unknown ticker, a period without prices and provider trouble. Provider text and URLs never reach the browser. */
export function sendMarketDataError(res, error, unavailableMessage) {
  if (error.status === 400) return res.status(400).json({ error: error.message });
  if (['SYMBOL_NOT_FOUND', 'NO_PRICES'].includes(error.code)) return res.status(404).json({ error: error.message, code: error.code });
  return res.status(503).json({ error: unavailableMessage, code: 'PROVIDER_UNAVAILABLE' });
}
