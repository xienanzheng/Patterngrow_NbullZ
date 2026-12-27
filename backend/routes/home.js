import express from 'express';
import { DAILY_JOB_MODEL } from '../utils/accountability.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { getHomeStock, unavailableStock } from '../utils/homeStocks.js';
import { mapWithin } from '../utils/mapWithLimit.js';
import { normalizeSymbol } from '../utils/marketData.js';
import { isStale } from '../utils/modelOutputs.js';
import { homeStocksLimiter } from '../utils/rateLimits.js';
import { isNotSetUp, sendServerError, warnNotSetUp } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { watchlistSymbols } from '../utils/watchlistRows.js';
import { within } from '../utils/within.js';

const router = express.Router();

router.use(requireAuth);

const DAY_MS = 86_400_000;
const VISIT_MS = 30 * 60_000;
const ALERT_CAP = 20;
const REQUESTS_AT_ONCE = 6;
// As on the watchlist: a slow provider must not use up the time of the whole function.
const TIME_LIMIT_MS = 25_000;
const QUERY_LIMIT_MS = 5_000;

const daysBefore = (now, days) => new Date(now - days * DAY_MS).toISOString();

async function read(query) {
  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_LIMIT_MS));
  if (error) throw error;
  return data;
}

const NO_VISIT = { last_seen_at: null, previous_seen_at: null };

async function loadVisit(userId) {
  const [visit] = await read(supabaseAdmin.from('user_preferences').select('last_seen_at, previous_seen_at').eq('user_id', userId));
  return visit ?? NO_VISIT;
}

/** Whether the last visit is over: the page has not been opened for 30 minutes, or never. */
const isOver = (visit, now) => now - new Date(visit.last_seen_at) > VISIT_MS;

async function loadWatchlist(userId) {
  const list = await within(QUERY_LIMIT_MS, watchlistSymbols(userId), null);
  if (!list) throw new Error('no answer in time');
  return list;
}

async function loadAlerts(userId, since) {
  const rows = await read(supabaseAdmin
    .from('alert_events')
    .select('id, symbol, message, triggered_at')
    .eq('user_id', userId)
    .gt('triggered_at', since)
    .order('triggered_at', { ascending: false })
    .limit(ALERT_CAP));
  return rows.map((row) => ({ id: row.id, symbol: normalizeSymbol(row.symbol), message: row.message, triggeredAt: row.triggered_at }));
}

/** What the daily job saved for these symbols, newest first, without what is too old to show. */
async function loadSaved(query, symbols, now) {
  // Five trading days are never more than two weeks, holidays included, so older rows need not be read.
  const rows = await read(query.in('symbol', symbols).gte('as_of', daysBefore(now, 14).slice(0, 10)).order('as_of', { ascending: false }));
  return rows.filter((row) => !isStale(row.as_of, now));
}

function toSecondOpinion(row) {
  return row ? { asOf: row.as_of, lastClose: row.last_close, points: { 5: row.p5, 20: row.p20, 60: row.p60 } } : null;
}

// Without a score when there were fewer than three headlines.
function toNews(row) {
  return row ? { sentiment: row.sentiment, articleCount: row.article_count, asOf: row.as_of } : null;
}

router.get('/', async (req, res) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const missing = [];
    // A part that cannot be read is left blank and named, and the rest still goes out.
    const part = (name, loading, blank) => loading.catch((error) => {
      console.warn(`My page: ${name} unavailable:`, error.message);
      missing.push(name);
      return blank;
    });

    const [visit, { symbols }] = await Promise.all([
      part('visit', loadVisit(userId), NO_VISIT),
      part('watchlist', loadWatchlist(userId), { symbols: [] }),
    ]);
    const since = isOver(visit, now) ? visit.last_seen_at : visit.previous_seen_at;

    // The job works for every watchlist, so only the reader's own symbols are asked for. Of a forecast's 60 points
    // the page needs three.
    const forecastRows = supabaseAdmin
      .from('model_forecasts')
      .select('symbol, as_of, last_close, p5:points->4, p20:points->19, p60:points->59')
      .eq('model', DAILY_JOB_MODEL);
    const newsRows = supabaseAdmin.from('news_sentiment').select('symbol, as_of, sentiment, article_count');
    const [alerts, forecasts, news] = await Promise.all([
      part('alerts', loadAlerts(userId, since ?? daysBefore(now, 7)), []),
      part('secondOpinion', loadSaved(forecastRows, symbols, now), []),
      part('news', loadSaved(newsRows, symbols, now), []),
    ]);

    const saved = Object.fromEntries(symbols.map((symbol) => [symbol, {
      secondOpinion: toSecondOpinion(forecasts.find((row) => row.symbol === symbol)),
      news: toNews(news.find((row) => row.symbol === symbol)),
    }]));
    res.json({ since, alerts, saved, missing });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.post('/seen', async (req, res) => {
  try {
    const now = new Date();
    const visit = await loadVisit(req.user.id);
    const { error } = await supabaseAdmin.from('user_preferences').upsert({
      user_id: req.user.id,
      last_seen_at: now.toISOString(),
      // Moved only when a new visit starts, so a refresh or a second tab does not hide what is new.
      ...(isOver(visit, now) && { previous_seen_at: visit.last_seen_at }),
    }, { onConflict: 'user_id' });
    if (error) throw error;
    res.status(204).send();
  } catch (error) {
    if (!isNotSetUp(error)) return sendServerError(res, error);
    warnNotSetUp(req, error);
    res.status(503).json({ error: 'Visits are not set up on this site yet, so this one was not saved.', code: 'NOT_SET_UP' });
  }
});

router.get('/stocks', homeStocksLimiter, async (req, res) => {
  try {
    const { symbols, omitted } = await watchlistSymbols(req.user.id);
    const rows = await mapWithin(TIME_LIMIT_MS, symbols, REQUESTS_AT_ONCE, getHomeStock, unavailableStock);
    res.json({ rows, omitted, fetchedAt: new Date().toISOString() });
  } catch (error) {
    sendServerError(res, error);
  }
});

export default router;
