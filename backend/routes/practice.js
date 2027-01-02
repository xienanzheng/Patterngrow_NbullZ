import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { loadModelHistory } from '../utils/computeSignals.js';
import { verifyCronSecret } from '../utils/cronSecret.js';
import { mapWithin } from '../utils/mapWithLimit.js';
import { isSiteOwner } from '../utils/owners.js';
import { advance, newPots, nextCheck } from '../utils/practice.js';
import { homeStocksLimiter } from '../utils/rateLimits.js';
import { isNotSetUp, sendServerError, warnNotSetUp } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { finishedSessions } from '../utils/tradingDays.js';
import { watchlistSymbols } from '../utils/watchlistRows.js';
import { queryInTime } from '../utils/within.js';

const router = express.Router();

const REQUESTS_AT_ONCE = 6;
// As on the watchlist: a slow provider must not use up the time of the whole function.
const TIME_LIMIT_MS = 25_000;

const table = () => supabaseAdmin.from('practice_accounts');

async function ask(query) {
  const { data, error } = await queryInTime(query);
  if (error) throw error;
  return data;
}

/** The finished daily bars of a stock, null when there is no such stock, or undefined when they could not be loaded. */
async function loadBars(symbol) {
  try {
    return finishedSessions((await loadModelHistory(symbol)).history);
  } catch (error) {
    if (['SYMBOL_NOT_FOUND', 'NO_PRICES'].includes(error.code)) return null;
    console.warn('Practice account: no prices for', symbol, error.message);
    return undefined;
  }
}

/** A Map from each ticker to what loadBars gives. */
const loadHistories = async (symbols) => new Map(await mapWithin(
  TIME_LIMIT_MS, symbols, REQUESTS_AT_ONCE, async (symbol) => [symbol, await loadBars(symbol)], (symbol) => [symbol, undefined],
));

const toAccount = ({ started_at: startedAt, state }) => ({ startedAt, ...state, nextCheck: nextCheck(state) });

// Vercel's scheduler asks with GET, after the US markets have closed. A second run on the same day changes nothing.
router.get('/run', async (req, res) => {
  if (!verifyCronSecret(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const accounts = await ask(table().select('user_id, state, version'));
    const histories = await loadHistories([...new Set(accounts.flatMap(({ state }) => Object.keys(state.pots)))]);
    let updated = 0;
    for (const { user_id: userId, state, version } of accounts) {
      const next = advance(state, histories);
      if (!next) continue;
      // Changes no row when the account was stopped or changed meanwhile.
      const saved = await ask(table().update({ state: next, version: version + 1 }).eq('user_id', userId).eq('version', version).select('user_id'));
      updated += saved.length;
    }
    res.json({ accounts: accounts.length, updated });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.use(requireAuth);

const route = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    if (!isNotSetUp(error)) return sendServerError(res, error);
    warnNotSetUp(req, error);
    res.status(503).json({ error: 'The practice account is not set up on this site yet.', code: 'NOT_SET_UP' });
  }
};

// The prices of every account are loaded in one run, so for now only the owner of the site has one.
router.get('/', route(async (req, res) => {
  if (!isSiteOwner(req.user.id)) return res.json({ available: false, account: null });
  const [row] = await ask(table().select('started_at, state').eq('user_id', req.user.id));
  res.json({ available: true, account: row ? toAccount(row) : null });
}));

router.post('/', homeStocksLimiter, route(async (req, res) => {
  if (!isSiteOwner(req.user.id)) return res.status(403).json({ error: 'Only the owner of this site can start a practice account.' });
  const { symbols } = await queryInTime(watchlistSymbols(req.user.id));
  if (!symbols.length) return res.status(400).json({ error: 'Your watchlist is empty. Add the stocks that the strategy should trade first.' });

  const histories = await loadHistories(symbols);
  const failed = symbols.filter((symbol) => histories.get(symbol) === undefined);
  if (failed.length) {
    return res.status(503).json({ error: `The prices of ${failed.join(', ')} could not be loaded, so nothing was started. Please try again in a few minutes.` });
  }
  const pots = newPots(histories);
  if (!pots) return res.status(400).json({ error: 'None of the stocks on your watchlist has prices.' });

  const { data, error } = await queryInTime(table()
    .insert({ user_id: req.user.id, state: { ...pots, trades: [], values: [] } })
    .select('started_at, state')
    .single());
  if (error?.code === '23505') return res.status(409).json({ error: 'Your practice account is running already.' });
  if (error) throw error;
  res.status(201).json({ account: toAccount(data) });
}));

router.delete('/', route(async (req, res) => {
  await ask(table().delete().eq('user_id', req.user.id).select('user_id'));
  res.status(204).send();
}));

export default router;
