import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { directionalForecast } from '../utils/classifier.js';
import { computeConvictionScore, loadModelHistory } from '../utils/computeSignals.js';
import { mapWithLimit } from '../utils/mapWithLimit.js';
import { normalizeSymbol, SymbolNotFoundError } from '../utils/marketData.js';
import { quotesLimiter, scanLimiter } from '../utils/rateLimits.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { getWatchlistQuote } from '../utils/watchlistQuotes.js';

const router = express.Router();

router.use(requireAuth);

const SYMBOL_CAP = 60;
const REQUESTS_AT_ONCE = 6;

async function watchlistSymbols(userId) {
  const { data, error } = await supabaseAdmin
    .from('watchlists')
    .select('symbol')
    .eq('user_id', userId);
  if (error) throw error;
  return [...new Set((data ?? []).map((row) => row.symbol))].slice(0, SYMBOL_CAP);
}

router.get('/quotes', quotesLimiter, async (req, res) => {
  try {
    const symbols = await watchlistSymbols(req.user.id);
    const rows = await mapWithLimit(symbols, REQUESTS_AT_ONCE, getWatchlistQuote);
    res.json({ fetchedAt: new Date().toISOString(), rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/scan', scanLimiter, async (req, res) => {
  try {
    const symbols = await watchlistSymbols(req.user.id);
    const notFound = [];
    const rows = await mapWithLimit(symbols, REQUESTS_AT_ONCE, async (symbol) => {
      try {
        const history = await loadModelHistory(symbol);
        const conviction = computeConvictionScore(history);
        const directional = directionalForecast(history, { horizon: 5 });
        const latest = history.at(-1);
        const previous = history.at(-2);
        return {
          symbol,
          close: latest?.close ?? null,
          changePercent: latest?.close && previous?.close
            ? ((latest.close - previous.close) / previous.close) * 100
            : null,
          conviction: {
            score: conviction.score, label: conviction.label, insufficientData: Boolean(conviction.insufficientData),
          },
          probUp: directional?.probUp ?? null,
          accuracy: directional?.accuracy ?? null,
        };
      } catch (err) {
        if (err.code === 'SYMBOL_NOT_FOUND') notFound.push(symbol);
        else console.warn('Scan failed for', symbol, err.message);
        return null;
      }
    });

    const ranked = rows.filter(Boolean).sort((a, b) => b.conviction.score - a.conviction.score);
    res.json({
      rows: ranked,
      scannedAt: new Date().toISOString(),
      notFound,
      skipped: symbols.length - ranked.length - notFound.length,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('watchlists')
      .select('id, symbol, inserted_at')
      .eq('user_id', req.user.id)
      .order('inserted_at', { ascending: false });

    if (error) throw error;
    res.json({ rows: data ?? [] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const symbolRaw = req.body?.symbol;
    if (typeof symbolRaw !== 'string' || !symbolRaw.trim()) {
      return res.status(400).json({ error: 'Symbol is required.' });
    }
    const symbol = normalizeSymbol(symbolRaw);

    const { data: existing, error: lookupError } = await supabaseAdmin
      .from('watchlists')
      .select('id')
      .eq('user_id', req.user.id)
      .eq('symbol', symbol)
      .maybeSingle();

    if (lookupError) throw lookupError;
    if (existing) {
      return res.status(409).json({ error: `${symbol} is already on your watchlist.` });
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
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: 'Watchlist id required.' });
    }
    const { error } = await supabaseAdmin
      .from('watchlists')
      .delete()
      .eq('id', id)
      .eq('user_id', req.user.id);

    if (error) throw error;
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
