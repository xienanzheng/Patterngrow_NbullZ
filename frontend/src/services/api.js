const rawBase = (import.meta.env.VITE_API_BASE_URL ?? '').trim();
const apiBase =
  rawBase === '' || rawBase === '/'
    ? ''
    : rawBase.endsWith('/') && rawBase.length > 1
      ? rawBase.slice(0, -1)
      : rawBase;

function buildUrl(path) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!apiBase) {
    return normalizedPath;
  }
  if (apiBase.startsWith('/') && normalizedPath.startsWith(apiBase)) {
    return normalizedPath;
  }
  return `${apiBase}${normalizedPath}`;
}

async function parseBody(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function request(path, { method = 'GET', body, token, headers, signal, keepalive } = {}) {
  const response = await fetch(buildUrl(path), {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    signal,
    keepalive,
    credentials: 'include',
  });

  if (!response.ok) {
    const errorBody = await parseBody(response);
    const plainTextError = typeof errorBody === 'string' && !/^\s*</.test(errorBody)
      ? errorBody.trim().slice(0, 300)
      : null;
    const message = errorBody?.error ?? plainTextError ?? `Request failed with status ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.code = errorBody?.code ?? null;
    error.body = errorBody;
    throw error;
  }

  return parseBody(response);
}

export function getQuote(symbol) {
  return request(`/api/analytics/quote?symbol=${encodeURIComponent(symbol)}`);
}

export function getHistory(symbol, { range = '1y', interval = '1d' } = {}) {
  const params = new URLSearchParams({ symbol, range, interval });
  return request(`/api/analytics/history?${params.toString()}`);
}

/** Rejects when the ticker does not exist. Any other failure says nothing about the ticker, so it passes. */
export async function checkSymbol(symbol) {
  try {
    await getHistory(symbol, { range: '5d' });
  } catch (error) {
    if (error.code === 'SYMBOL_NOT_FOUND') throw error;
  }
}

export function searchSymbols(query, { signal } = {}) {
  return request(`/api/analytics/search?q=${encodeURIComponent(query)}`, { signal });
}

export function getNews(symbol) {
  return request(`/api/analytics/news?symbol=${encodeURIComponent(symbol)}`);
}

export function getSecondOpinion(symbol, { signal, token } = {}) {
  return request(`/api/analytics/second-opinion?symbol=${encodeURIComponent(symbol)}`, { signal, token });
}

export function getNewsSentiment(symbol, { signal, token } = {}) {
  return request(`/api/analytics/news-sentiment?symbol=${encodeURIComponent(symbol)}`, { signal, token });
}

export function getInsights(symbol, { signal, token, ...options } = {}) {
  const params = new URLSearchParams({ symbol });
  Object.entries(options).forEach(([key, value]) => {
    if (value == null) return;
    params.set(key, value);
  });
  return request(`/api/analytics/insights?${params.toString()}`, { signal, token });
}

// Both manual refreshes and configuration changes must share the same gate.
// Invalidation also protects state updates when a fetch mock/provider ignores abort.
export function createLatestRequestGate() {
  let active = null;
  return {
    start() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      return {
        signal: controller.signal,
        isCurrent: () => active === controller && !controller.signal.aborted,
      };
    },
    cancel() {
      active?.abort();
      active = null;
    },
  };
}

export function getRecordedHistory(symbol, { token, signal } = {}) {
  return request(`/api/analytics/recorded-history?${new URLSearchParams({ symbol })}`, { token, signal });
}

export function getFundamentals(symbol) {
  return request(`/api/analytics/fundamentals?symbol=${encodeURIComponent(symbol)}`);
}

export function getCompanyDetails(symbol) {
  return request(`/api/analytics/company?symbol=${encodeURIComponent(symbol)}`);
}

export function getMetadata(filters = {}) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value == null || value === '') return;
    params.set(key, value);
  });
  const query = params.toString();
  const path = query ? `/api/analytics/metadata?${query}` : '/api/analytics/metadata';
  return request(path);
}

export function upsertMetadataRow(row, token) {
  return request('/api/analytics/metadata/manual', {
    method: 'POST',
    body: row,
    token,
  });
}

export function uploadMetadataCsv(csv, token) {
  return request('/api/analytics/metadata/csv', {
    method: 'POST',
    body: { csv },
    token,
  });
}

export function getAccountability(symbol, token) {
  return request(`/api/analytics/accountability?symbol=${encodeURIComponent(symbol)}`, { token });
}

export function getEvaluation(symbol, options = {}) {
  const params = new URLSearchParams({ symbol });
  Object.entries(options).forEach(([key, value]) => {
    if (value == null || value === '') return;
    params.set(key, value);
  });
  return request(`/api/analytics/evaluate?${params.toString()}`);
}

export function getWatchlist(token) {
  return request('/api/watchlist', { token });
}

export function getWatchlistQuotes(token) {
  return request('/api/watchlist/quotes', { token });
}

export function scanWatchlist(token) {
  return request('/api/watchlist/scan', { token });
}

export function getAlerts(token) {
  return request('/api/alerts', { token });
}

export function createAlert({ symbol, ruleType, threshold }, token) {
  return request('/api/alerts', { method: 'POST', body: { symbol, ruleType, threshold }, token });
}

export function deleteAlert(id, token) {
  return request(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE', token });
}

export function markAlertEventsSeen(token) {
  return request('/api/alerts/events/seen', { method: 'POST', body: {}, token });
}

export function getPositions(token) {
  return request('/api/positions', { token });
}

export function createPosition({ symbol, shares, costBasis, openedAt }, token) {
  return request('/api/positions', { method: 'POST', body: { symbol, shares, costBasis, openedAt }, token });
}

export function updatePosition(id, { shares, costBasis }, token) {
  return request(`/api/positions/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { shares, costBasis },
    token,
  });
}

export function deletePosition(id, token) {
  return request(`/api/positions/${encodeURIComponent(id)}`, { method: 'DELETE', token });
}

export function addWatchlistSymbol(symbol, token) {
  return request('/api/watchlist', {
    method: 'POST',
    body: { symbol },
    token,
  });
}

export function removeWatchlistSymbol(id, token) {
  return request(`/api/watchlist/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });
}

export function postChatMessage({ prompt, provider, model, apiKey, temperature, symbol }, token) {
  return request('/api/analytics/chat', {
    method: 'POST',
    body: {
      prompt,
      provider,
      model,
      apiKey,
      temperature,
      symbol,
    },
    token,
  });
}

export function getPreferences(token, { signal } = {}) {
  return request('/api/user/preferences', { token, signal });
}

export function updatePreferences(prefs, token) {
  return request('/api/user/preferences', {
    method: 'PUT',
    body: prefs,
    token,
    keepalive: true, // a save still arrives when the page is closed while it runs
  });
}

export function getHome(token) {
  return request('/api/home', { token });
}

export function getHomeStocks(token) {
  return request('/api/home/stocks', { token });
}

export function markHomeSeen(token) {
  return request('/api/home/seen', { method: 'POST', token });
}

export function getPredictions(token) {
  return request('/api/predictions', { token });
}

export function createPrediction({ symbol, direction, horizonDays, note }, token) {
  return request('/api/predictions', { method: 'POST', body: { symbol, direction, horizonDays, note }, token });
}

export function withdrawPrediction(id, token) {
  return request(`/api/predictions/${encodeURIComponent(id)}/withdraw`, { method: 'POST', token });
}

export function connectBroker({ keyId, secretKey, isPaper }, token) {
  return request('/api/broker/connect', { method: 'PUT', body: { keyId, secretKey, isPaper }, token });
}

export function getBrokerPortfolio(token) {
  return request('/api/broker/portfolio', { token });
}

export function placeBrokerOrder({ symbol, side, qty }, token) {
  return request('/api/broker/order', { method: 'POST', body: { symbol, side, qty }, token });
}

export function disconnectBroker(token) {
  return request('/api/broker/connect', { method: 'DELETE', token });
}

export function runBacktest({ symbol, benchmark, period, strategy, initialCapital, stopLossPct, takeProfitPct }, token) {
  return request('/api/backtests/run', {
    method: 'POST',
    token,
    body: { symbol, benchmark, period, strategy, initialCapital, stopLossPct, takeProfitPct },
  });
}

// Read-only research endpoints; cancellation prevents stale symbol responses.
export function getMarketResearch(symbol, { range = '1y', interval = '1d', signal } = {}) {
  const params = new URLSearchParams({ symbol, range, interval });
  return request(`/api/analytics/research?${params.toString()}`, { signal });
}

export function getMarketComparison(symbol, { benchmark = 'SPY', range = '1y', signal } = {}) {
  const params = new URLSearchParams({ symbol, benchmark, range });
  return request(`/api/analytics/comparison?${params.toString()}`, { signal });
}

export function getProviderStatus(signal) {
  return request('/api/analytics/providers', { signal });
}
