import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { computeConvictionScore, loadModelHistory } from '../utils/computeSignals.js';
import { mapWithin } from '../utils/mapWithLimit.js';
import { normalizeSymbol, SymbolNotFoundError } from '../utils/marketData.js';
import { predictFuturePrices } from '../utils/predictions.js';
import { addLimiter, quotesLimiter, scanLimiter } from '../utils/rateLimits.js';
import { sendServerError } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { getWatchlistQuote, unavailableQuote } from '../utils/watchlistQuotes.js';

const router = express.Router();

router.use(requireAuth);

const SYMBOL_CAP = 60;
const REQUESTS_AT_ONCE = 6;
// A slow provider must not use up the time of the whole function: what is late is reported as missing.
const TIME_LIMIT_MS = 25_000;

/** A user's rows, newest first. Tickers saved before they were normalised (BRK.B) read as BRK-B. */
async function savedRows(userId) {
  const { data, error } = await supabaseAdmin
    .from('watchlists')
    .select('id, symbol, inserted_at')
    .eq('user_id', userId)
    .order('inserted_at', { ascending: false })
    .order('id');
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, symbol: normalizeSymbol(row.symbol) }));
}

/** The first tickers of a watchlist, up to the cap, and how many that leaves out. */
async function watchlistSymbols(userId) {
  const all = [...new Set((await savedRows(userId)).map((row) => row.symbol))];
  const symbols = all.slice(0, SYMBOL_CAP);
  return { symbols, omitted: all.length - symbols.length };
}

router.get('/quotes', quotesLimiter, async (req, res) => {
  try {
    const { symbols, omitted } = await watchlistSymbols(req.user.id);
    const rows = await mapWithin(TIME_LIMIT_MS, symbols, REQUESTS_AT_ONCE, getWatchlistQuote, unavailableQuote);
    res.json({ fetchedAt: new Date().toISOString(), rows, omitted });
  } catch (error) {
    sendServerError(res, error);
  }
});

/** Where the 80% range ends, also in percent from the last price. Null when there is not enough history. */
function forecastRange(history) {
  const forecast = predictFuturePrices(history);
  if (!forecast.length) return null;
  const { value, lower, upper } = forecast.at(-1);
  return {
    days: forecast.length, lower, upper, lowerPercent: (lower / value - 1) * 100, upperPercent: (upper / value - 1) * 100,
  };
}

router.get('/scan', scanLimiter, async (req, res) => {
  try {
    const { symbols, omitted } = await watchlistSymbols(req.user.id);
    const notFound = [];
    const rows = await mapWithin(TIME_LIMIT_MS, symbols, REQUESTS_AT_ONCE, async (symbol) => {
      try {
        const { history, changePercent } = await loadModelHistory(symbol);
        const conviction = computeConvictionScore(history);
        return {
          symbol,
          close: history.at(-1)?.close ?? null,
          changePercent,
          conviction: {
            score: conviction.score, label: conviction.label, insufficientData: Boolean(conviction.insufficientData),
          },
          forecastRange: forecastRange(history),
        };
      } catch (err) {
        if (err.code === 'SYMBOL_NOT_FOUND') notFound.push(symbol);
        else console.warn('Scan failed for', symbol, err.message);
        return null;
      }
    }, () => null);

    const ranked = rows.filter(Boolean).sort((a, b) => b.conviction.score - a.conviction.score);
    res.json({
      rows: ranked,
      scannedAt: new Date().toISOString(),
      notFound,
      skipped: symbols.length - ranked.length - notFound.length,
      omitted,
    });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.get('/', async (req, res) => {
  try {
    const rows = await savedRows(req.user.id);
    res.json({ rows: rows.filter((row, i) => rows.findIndex((other) => other.symbol === row.symbol) === i) });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.post('/', addLimiter, async (req, res) => {
  try {
    const symbolRaw = req.body?.symbol;
    if (typeof symbolRaw !== 'string' || !symbolRaw.trim()) {
      return res.status(400).json({ error: 'Symbol is required.' });
    }
    const symbol = normalizeSymbol(symbolRaw);

    const saved = new Set((await savedRows(req.user.id)).map((row) => row.symbol));
    if (saved.has(symbol)) {
      return res.status(409).json({ error: `${symbol} is already on your watchlist.` });
    }
    if (saved.size >= SYMBOL_CAP) {
      return res.status(400).json({ error: `Your watchlist has ${saved.size} tickers, and ${SYMBOL_CAP} is the most it can hold. Remove one first.` });
    }

    // Only a definite "no such ticker" blocks saving; provider trouble does not.
    if ((await getWatchlistQuote(symbol)).status === 'not_found') {
      const notFound = new SymbolNotFoundError(symbol);
      return res.status(notFound.status).json({ error: notFound.message, code: notFound.code });
    }

    const { data, error } = await supabaseAdmin
      .from('watchlists')
      .insert({ symbol, user_id: req.user.id })
      .select('id, symbol, inserted_at')
      .single();

    if (error?.code === '23505') {
      return res.status(409).json({ error: `${symbol} is already on your watchlist.` });
    }
    if (error) throw error;
    res.status(201).json({ row: data });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: 'Watchlist id required.' });
    }
    const rows = await savedRows(req.user.id);
    const symbol = rows.find((row) => String(row.id) === id)?.symbol;
    if (symbol) {
      // The list shows a ticker once, so removing it removes every spelling of it.
      const { error } = await supabaseAdmin
        .from('watchlists')
        .delete()
        .eq('user_id', req.user.id)
        .in('id', rows.filter((row) => row.symbol === symbol).map((row) => row.id));
      if (error) throw error;
    }
    res.status(204).send();
  } catch (error) {
    sendServerError(res, error);
  }
});

export default router;
