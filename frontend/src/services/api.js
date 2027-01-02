import { countsTyped } from '../utils/home.js';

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

/** The strategy that trades by itself with pretend money. */
export function getPractice(token) {
  return request('/api/practice', { token });
}

export function startPractice(token) {
  return request('/api/practice', { method: 'POST', token });
}

export function stopPractice(token) {
  return request('/api/practice', { method: 'DELETE', token });
}

/**
 * What the reader holds, for holdingsView. The positions typed on the Portfolio tab are only asked for when they count. When
 * one of the two fails, the other is given with the reason as `failure`. This fails when that leaves nothing to show.
 */
export async function getHoldings(token) {
  const settle = (asked) => asked.then((answer) => ({ answer }), (error) => ({ error }));
  const { answer: broker = null, error: brokerError } = await settle(request('/api/broker/holdings', { token }));
  if (broker && !countsTyped(broker)) return { broker, typed: null };
  const { answer: typed = null, error: typedError } = await settle(getPositions(token));
  const error = brokerError ?? typedError;
  if (!error) return { broker, typed };
  const isLeft = broker ? broker.accounts.length + broker.problems.length : typed?.rows.length;
  if (!isLeft) throw error;
  return { broker, typed, failure: error.message };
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

export function getBrokerConnections(token) {
  return request('/api/broker/connections', { token });
}

export function connectBroker(broker, { credentials, agreed }, token) {
  return request(`/api/broker/connections/${encodeURIComponent(broker)}`, { method: 'PUT', body: { credentials, agreed }, token });
}

export function disconnectBroker(broker, token) {
  return request(`/api/broker/connections/${encodeURIComponent(broker)}`, { method: 'DELETE', token });
}

/** Gives the address of the broker's own sign-in page. */
export function startBrokerSignIn(broker, token) {
  return request(`/api/broker/connections/${encodeURIComponent(broker)}/start`, { method: 'POST', token });
}

/** Gives the address of the page where a brokerage is added, or repaired when `reconnect` names its connection. */
export function getBrokerPortal(broker, reconnect, token) {
  return request(`/api/broker/connections/${encodeURIComponent(broker)}/portal`, { method: 'POST', body: { reconnect }, token });
}

export function getBrokerAccounts(token) {
  return request('/api/broker/accounts', { token });
}

const brokerAccountPath = ({ broker, id }) => `/api/broker/accounts/${encodeURIComponent(broker)}/${encodeURIComponent(id)}`;

/** The holdings and the orders of one account. */
export function getBrokerAccount(account, token) {
  return request(brokerAccountPath(account), { token });
}

export function cancelBrokerOrder(account, orderId, token) {
  return request(`${brokerAccountPath(account)}/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', token });
}

/** Asks what an order would be. Nothing is placed. */
export function previewOrder({ broker, id }, order, token) {
  return request('/api/broker/orders/preview', { method: 'POST', body: { broker, accountId: id, ...order }, token });
}

// No confirm takes longer. A connection that dropped can also stay silent, and then the page has to go on and ask how the order stands.
const CONFIRM_WAIT_MS = 90_000;

export function confirmOrder(id, token) {
  return request(`/api/broker/orders/${encodeURIComponent(id)}/confirm`, { method: 'POST', token, signal: AbortSignal.timeout(CONFIRM_WAIT_MS) });
}

/** The yes to the question that the broker has about an order. */
export function answerOrder({ id, questionId }, token) {
  return request(`/api/broker/orders/${encodeURIComponent(id)}/answer`, {
    method: 'POST', body: { questionId }, token, signal: AbortSignal.timeout(CONFIRM_WAIT_MS),
  });
}

/** The no to that question. No broker is asked, so this is as quick as reading an order. */
export function declineQuestion({ id, questionId }, token) {
  return request(`/api/broker/orders/${encodeURIComponent(id)}/decline`, {
    method: 'POST', body: { questionId }, token, signal: AbortSignal.timeout(10_000),
  });
}

export function getOrder(id, token) {
  return request(`/api/broker/orders/${encodeURIComponent(id)}`, { token, signal: AbortSignal.timeout(10_000) });
}

/** The orders that were confirmed on this site, newest first. */
export function getSiteOrders(token) {
  return request('/api/broker/orders', { token });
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
