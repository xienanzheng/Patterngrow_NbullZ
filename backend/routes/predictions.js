import express from 'express';
import { sharesSince, splitDays } from '../utils/accountability.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { hasClose, sessionDate } from '../utils/backtesting.js';
import { mapWithin } from '../utils/mapWithLimit.js';
import { fetchYahooHistory, normalizeSymbol } from '../utils/marketData.js';
import { getSecondOpinion, isFollowedBy } from '../utils/modelOutputs.js';
import { predictionsLimiter } from '../utils/rateLimits.js';
import { createRequestCache } from '../utils/requestCache.js';
import { isNotSetUp, sendMarketDataError, sendServerError, warnNotSetUp } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { LOADABLE_SYMBOL } from '../utils/symbolSearch.js';
import { addTradingDays, tradingCalendar } from '../utils/tradingDays.js';
import { gradePredictions, HORIZONS, summarise } from '../utils/userPredictions.js';
import { QUERY_LIMIT_MS } from '../utils/within.js';

const router = express.Router();

router.use(requireAuth, predictionsLimiter);

const ROW_CAP = 200;
const OPEN_CAP = 100;
// A withdrawn call makes room for another and stays stored, so the open ones alone are no limit.
const DAY_CAP = 100;
const DAY_MS = 86_400_000;
const PAGE_ROWS = 1000; // PostgREST can be set to give fewer in one answer
const NOTE_LENGTH = 280;
const HORIZON_NAMES = { 5: '1 week', 20: '1 month', 60: '3 month' };

// For marking what is due. What is late or left out waits for the next request.
const SYMBOL_CAP = 20;
const REQUESTS_AT_ONCE = 6;
const TIME_LIMIT_MS = 20_000;
const CACHE_TTL_MS = 5 * 60_000;

// Five years of a stock are about 300 kB.
const cached = createRequestCache({ maxEntries: 100 });

const calls = () => supabaseAdmin.from('user_predictions');
const utcDay = (now) => now.toISOString().slice(0, 10);
// No exchange closes its session before its day has begun in UTC, and all have by the end of it.
const isDue = (row, now) => !row.withdrawn_at && !row.graded_at && row.target_date <= utcDay(now);

function sendSaveError(res, error) {
  if (!isNotSetUp(error)) return sendServerError(res, error);
  warnNotSetUp(res.req, error);
  return res.status(503).json({ error: 'Predictions are not set up on this site yet, so nothing was saved.', code: 'NOT_SET_UP' });
}

/** A row for the browser. `isWaiting` is whether the call is due and its price could not be loaded. */
function toRow(row, isWaiting = false) {
  return {
    id: row.id,
    symbol: row.symbol,
    direction: row.direction,
    horizonDays: row.horizon,
    priceDate: row.price_date,
    startPrice: row.start_price,
    targetDate: row.target_date,
    note: row.note,
    secondOpinion: row.second_opinion,
    status: row.withdrawn_at ? 'withdrawn' : row.outcome ?? (isWaiting ? 'waiting' : 'open'),
    actualPrice: row.actual_price,
    actualDate: row.actual_date,
    changePercent: row.change_percent,
    createdAt: row.created_at,
  };
}

async function loadPrices(symbol) {
  // A price that was not final at this moment is not final either when it is read from the cache later on.
  const now = new Date();
  // A call waits until its reader comes back, and needs every split since it was made.
  return { history: await fetchYahooHistory(symbol, '5y', '1d'), now };
}

const keptPrices = (symbol) => cached(symbol, () => loadPrices(symbol), () => CACHE_TTL_MS);

/**
 * `[id, what to save]` for each of these calls on one stock that has its result, or `null` when the stock's
 * prices or its splits are not known.
 */
async function gradeSymbol(symbol, rows, load) {
  try {
    const { history, now } = await load(symbol);
    if (!history.splits) return null;
    return gradePredictions(rows, history, now).map((result) => [result.id, {
      outcome: result.outcome,
      actual_price: result.actualPrice,
      actual_date: result.actualDate,
      change_percent: result.changePercent,
      graded_at: new Date().toISOString(),
    }]);
  } catch (error) {
    console.warn('Prices unavailable for predictions on', symbol, error.message);
    return null;
  }
}

async function saveResult(userId, id, result) {
  const { error } = await calls()
    .update(result)
    .eq('id', id)
    .eq('user_id', userId)
    .is('withdrawn_at', null)
    .is('graded_at', null)
    .abortSignal(AbortSignal.timeout(5_000));
  if (error) console.warn('Prediction result not saved:', error.message);
}

// Only for reading: a write that is given up may still have been saved.
async function read(query) {
  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_LIMIT_MS));
  if (error) throw error;
  return data;
}

/** What the summary needs of every call the user ever made. A new call goes to the end, so it moves no other to another page. */
async function loadEveryCall(userId) {
  const rows = [];
  let page;
  do {
    page = await read(calls()
      .select('id, direction, second_opinion, outcome, withdrawn_at')
      .eq('user_id', userId)
      .order('created_at')
      .order('id')
      .range(rows.length, rows.length + PAGE_ROWS - 1));
    rows.push(...page);
  } while (page.length);
  return rows;
}

router.get('/', async (req, res) => {
  try {
    const userId = req.user.id;
    const today = utcDay(new Date());
    const [newest, due, every] = await Promise.all([
      read(calls().select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(ROW_CAP)),
      read(calls().select('*').eq('user_id', userId).is('withdrawn_at', null).is('graded_at', null).lte('target_date', today).limit(OPEN_CAP)),
      loadEveryCall(userId),
    ]);

    // Starts at any of the stocks, or those without prices could keep their places for good.
    const dueSymbols = [...new Set(due.map((row) => row.symbol))];
    const start = Math.floor(Math.random() * dueSymbols.length);
    const symbols = [...dueSymbols.slice(start), ...dueSymbols.slice(0, start)].slice(0, SYMBOL_CAP);
    const results = await mapWithin(TIME_LIMIT_MS, symbols, REQUESTS_AT_ONCE,
      (symbol) => gradeSymbol(symbol, due.filter((row) => row.symbol === symbol), keptPrices), () => null);
    const loaded = new Set(symbols.filter((_, i) => results[i]));
    const graded = new Map(results.flatMap((result) => result ?? []));
    // Awaited: on Vercel, what is not awaited can stop with the answer. A result that is not saved is found again.
    await Promise.all([...graded].map(([id, result]) => saveResult(userId, id, result)));

    // On the due day itself the session may still be open, which only its prices tell.
    const isWaiting = (row) => row.target_date < today || (row.target_date === today && !loaded.has(row.symbol));
    const withResult = (row) => toRow({ ...row, ...graded.get(row.id) }, isWaiting(row));
    res.json({
      rows: newest.map(withResult),
      summary: summarise(every.map(withResult)),
      older: Math.max(0, every.length - ROW_CAP),
    });
  } catch (error) {
    if (!isNotSetUp(error)) return sendServerError(res, error);
    warnNotSetUp(req, error);
    res.json({ rows: [], summary: summarise([]), notSetUp: true, older: 0 });
  }
});

// Yahoo restates earlier prices when a stock splits, and a saved forecast stays in the old shares. Its last price is the close
// of its own day, a few cents of correction aside, unless the stock has split.
const SAME_PRICE = 1.02;

/**
 * Whether TimesFM expects the stock above or below the last price of `history`, where the call starts, or `null`. A forecast
 * from before the last two sessions is about other days. Only somebody who follows the stock may see it.
 */
async function secondOpinionFor(userId, symbol, horizon, history) {
  const [followed, opinion] = await Promise.all([isFollowedBy(userId, symbol), getSecondOpinion(symbol)]);
  if (!followed || opinion.status !== 'ok') return null;
  const newest = history.filter(hasClose).slice(-2);
  const madeAt = newest.find((bar) => sessionDate(bar) === opinion.asOf)?.close;
  if (!madeAt || Math.max(madeAt / opinion.lastClose, opinion.lastClose / madeAt) > SAME_PRICE) return null;
  const change = opinion.points[horizon - 1]?.value - newest.at(-1).close;
  return change > 0 ? 'up' : change < 0 ? 'down' : null;
}

router.post('/', async (req, res) => {
  try {
    const { direction, horizonDays } = req.body ?? {};
    const symbol = typeof req.body?.symbol === 'string' ? normalizeSymbol(req.body.symbol) : '';
    const note = req.body?.note ?? '';
    if (!LOADABLE_SYMBOL.test(symbol)) {
      return res.status(400).json({ error: 'Enter a ticker of 1 to 20 letters, digits, dots, hyphens, ^ or =.' });
    }
    if (!['up', 'down'].includes(direction)) return res.status(400).json({ error: 'Choose up or down.' });
    if (!HORIZONS.includes(horizonDays)) return res.status(400).json({ error: 'Choose 5, 20 or 60 trading days.' });
    if (typeof note !== 'string' || note.trim().length > NOTE_LENGTH) {
      return res.status(400).json({ error: `A note is text of up to ${NOTE_LENGTH} characters.` });
    }

    const mine = () => calls().select('id').eq('user_id', req.user.id);
    const [recent, open] = await Promise.all([
      read(mine().gte('created_at', new Date(Date.now() - DAY_MS).toISOString())),
      read(mine().is('withdrawn_at', null).is('graded_at', null)),
    ]);
    if (recent.length >= DAY_CAP) {
      return res.status(400).json({
        error: `You made ${recent.length} calls in the last 24 hours, and ${DAY_CAP} is the most you can make in that time. Withdrawn calls count too. Try again later.`,
      });
    }
    if (open.length >= OPEN_CAP) {
      return res.status(400).json({ error: `You have ${open.length} open calls, and ${OPEN_CAP} is the most you can have. Withdraw one first.` });
    }

    let history;
    try {
      // Long enough to tell from its Saturdays whether this is a coin.
      history = await fetchYahooHistory(symbol, '3mo', '1d');
    } catch (error) {
      return sendMarketDataError(res, error, 'The price could not be loaded, so your call was not saved. Please try again shortly.');
    }
    // Yahoo restates every price as soon as it lists a split, also one for a day after the last price. Without the splits
    // nobody knows in which shares this price is.
    if (!history.splits) {
      return res.status(503).json({
        error: process.env.MARKET_DATA_PROVIDER === 'twelvedata'
          ? "This site's price source does not list stock splits, so predictions cannot be saved."
          : 'It could not be checked whether this stock has split, so your call was not saved. Please try again shortly.',
        code: 'PROVIDER_UNAVAILABLE',
      });
    }
    // The browser says what is called. The price and the dates are looked up here, so nobody can call yesterday's move.
    const latest = history.findLast(hasClose);
    const priceDate = sessionDate(latest);
    const splits = splitDays(history.splits, latest);
    const { data, error } = await calls().insert({
      user_id: req.user.id,
      symbol,
      direction,
      horizon: horizonDays,
      price_date: priceDate,
      start_price: latest.close * sharesSince(splits, priceDate),
      target_date: addTradingDays(priceDate, horizonDays, tradingCalendar(history)),
      note: note.trim() || null,
      second_opinion: await secondOpinionFor(req.user.id, symbol, horizonDays, history),
    }).select().single();
    if (error?.code === '23505') {
      return res.status(409).json({ error: `You already have an open ${HORIZON_NAMES[horizonDays]} call on ${symbol}. Withdraw it first.` });
    }
    if (error) throw error;
    res.status(201).json({ row: toRow(data) });
  } catch (error) {
    sendSaveError(res, error);
  }
});

router.post('/:id/withdraw', async (req, res) => {
  try {
    const { data: call, error } = await calls().select('*').eq('id', req.params.id).eq('user_id', req.user.id)
      .abortSignal(AbortSignal.timeout(QUERY_LIMIT_MS)).maybeSingle();
    // 22P02: the ID is no UUID, so no call has it.
    if (error && error.code !== '22P02') throw error;
    if (!call) return res.status(404).json({ error: 'This call no longer exists.' });

    const now = new Date();
    // A due call is marked first, or a wrong one could be taken back. One that cannot be marked may go: its stock
    // may be gone for good, and the call would stay in the way of a new one.
    const [result] = (isDue(call, now) && await gradeSymbol(call.symbol, [call], loadPrices)) || [];
    if (result) {
      await saveResult(req.user.id, ...result);
    } else {
      const withdrawn = await calls()
        .update({ withdrawn_at: now.toISOString() })
        .eq('id', call.id)
        .eq('user_id', req.user.id)
        .is('withdrawn_at', null)
        .is('graded_at', null)
        .select();
      if (withdrawn.error) throw withdrawn.error;
      if (withdrawn.data.length) return res.json({ row: toRow(withdrawn.data[0]) });
    }
    res.status(409).json({ error: 'This call is already marked or withdrawn. Reload the page to see it as it is now.' });
  } catch (error) {
    sendSaveError(res, error);
  }
});

export default router;
