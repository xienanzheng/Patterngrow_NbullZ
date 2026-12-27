// Reads what the daily job (jobs/daily) saved. The site has to work before its tables exist,
// so a table that cannot be read gives the status 'missing' and never an error.

import { sessionDate } from './backtesting.js';
import { normalizeSymbol } from './marketData.js';
import { supabaseAdmin } from './supabaseClient.js';
import { addTradingDays } from './tradingDays.js';

const MODEL = 'timesfm-2.5';
const MAX_AGE_TRADING_DAYS = 5;

async function newestRow(table, columns, filters) {
  try {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select(columns)
      .match(filters)
      .order('as_of', { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(5_000));
    if (error) throw error;
    return data[0] ?? null;
  } catch {
    console.warn(`${table} read unavailable.`);
    return null;
  }
}

// `asOf` is the day of the last price used. The job follows the US calendar for every stock. A sixth session
// makes it too old; a weekend or holiday after the fifth does not.
export function isStale(asOf, now) {
  const today = sessionDate({ date: now.toISOString(), datePrecision: 'timestamp', exchangeTimezone: 'America/New_York' });
  return addTradingDays(asOf, MAX_AGE_TRADING_DAYS + 1) <= today;
}

/**
 * Whether the user follows the symbol. The job works for every watchlist, so what it saved tells which tickers
 * are on one: only the person who follows a ticker may see it. False when the watchlist cannot be read.
 */
export async function isFollowedBy(userId, symbol) {
  try {
    const { data, error } = await supabaseAdmin
      .from('watchlists')
      .select('symbol')
      .eq('user_id', userId)
      .abortSignal(AbortSignal.timeout(5_000));
    if (error) throw error;
    return data.some((row) => normalizeSymbol(row.symbol) === symbol);
  } catch {
    console.warn('watchlists read unavailable.');
    return false;
  }
}

export const noSecondOpinion = (symbol) => ({ symbol, status: 'missing', model: MODEL, asOf: null, lastClose: null, points: [] });

export const noNewsSentiment = (symbol) => ({
  symbol, status: 'missing', sentiment: null, articleCount: null, asOf: null, headlinesFrom: null, headlinesTo: null,
});

/** The newest TimesFM forecast: 60 trading days with an 80% range. */
export async function getSecondOpinion(symbol, now = new Date()) {
  const row = await newestRow('model_forecasts', 'as_of, last_close, points', { symbol, model: MODEL });
  if (!row) return noSecondOpinion(symbol);
  return {
    symbol,
    status: isStale(row.as_of, now) ? 'stale' : 'ok',
    model: MODEL,
    asOf: row.as_of,
    lastClose: Number(row.last_close),
    points: row.points,
  };
}

/**
 * The newest news score, from -1 to +1, and when its oldest and newest headline were published.
 * The job saves no score for fewer than three headlines.
 */
export async function getNewsSentiment(symbol, now = new Date()) {
  // Every column, because a table from before the headline dates refuses their names.
  const row = await newestRow('news_sentiment', '*', { symbol });
  if (!row) return noNewsSentiment(symbol);
  return {
    symbol,
    status: isStale(row.as_of, now) ? 'stale' : row.sentiment == null ? 'not_enough' : 'ok',
    sentiment: row.sentiment == null ? null : Number(row.sentiment),
    articleCount: row.article_count,
    asOf: row.as_of,
    headlinesFrom: row.first_headline ?? null,
    headlinesTo: row.last_headline ?? null,
  };
}
