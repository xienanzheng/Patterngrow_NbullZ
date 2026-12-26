import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { hasClose, sessionDate } from '../utils/backtesting.js';
import { fetchQuote, fetchYahooHistory, normalizeSymbol } from '../utils/marketData.js';
import { portfolioLimiter } from '../utils/rateLimits.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const router = express.Router();

router.use(requireAuth);

const QUOTE_CAP = 30;

// Some exchanges quote in a hundredth of the currency people hold and pay in.
const MINOR_UNITS = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' };

function priceInMajorUnit(symbol, quote) {
  const price = quote?.regularMarketPrice ?? null;
  const major = MINOR_UNITS[quote?.currency];
  if (major) return { currency: major, price: price == null ? null : price / 100 };
  // Without a quote, only a plain US ticker is known to be in dollars: Yahoo adds a
  // suffix (.TO, .L) to every other listing.
  const usListing = /^[A-Z]{1,5}(-[A-Z]{1,2})?$/.test(normalizeSymbol(symbol));
  return { currency: quote?.currency ?? (usListing ? 'USD' : null), price };
}

function pickSpyRange(earliestOpenedAt) {
  const ageDays = (Date.now() - new Date(earliestOpenedAt).getTime()) / 86_400_000;
  // Always over-fetch so the window is guaranteed to contain the open date;
  // the start bar is then found by date, not by window edge. Yahoo answers `max`
  // with monthly bars, so older positions ask for a number of years.
  return ageDays <= 1700 ? '5y' : '100y';
}

router.get('/', portfolioLimiter, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('positions')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });
    if (error) throw error;

    const positions = data ?? [];
    const symbols = [...new Set(positions.map((p) => p.symbol))].slice(0, QUOTE_CAP);
    const quotes = {};
    await Promise.all(symbols.map(async (symbol) => {
      try {
        quotes[symbol] = await fetchQuote(symbol);
      } catch (err) {
        console.warn('Quote unavailable for position', symbol, err.message);
        quotes[symbol] = null;
      }
    }));

    let totalCost = 0;
    // P&L aggregates only over positions with a live price — otherwise one
    // failed quote reads as a phantom loss of that position's entire cost.
    let pricedCost = 0;
    let pricedValue = 0;
    let unpricedCount = 0;
    // Totals are in US dollars; other currencies are shown per row and left out here.
    let excludedFromTotals = 0;
    const rows = positions.map((p) => {
      const shares = Number(p.shares);
      const costBasis = Number(p.cost_basis);
      const { currency, price } = priceInMajorUnit(p.symbol, quotes[p.symbol]);
      const cost = shares * costBasis;
      const value = price != null ? shares * price : null;
      if (currency !== 'USD') {
        excludedFromTotals += 1;
      } else {
        totalCost += cost;
        if (value != null) {
          pricedCost += cost;
          pricedValue += value;
        } else {
          unpricedCount += 1;
        }
      }
      return {
        id: p.id,
        symbol: p.symbol,
        shares,
        costBasis,
        openedAt: p.opened_at,
        currency,
        price,
        cost,
        value,
        pnl: value != null ? value - cost : null,
        pnlPct: value != null && cost > 0 ? ((value - cost) / cost) * 100 : null,
      };
    });

    // SPY shown beside the gain, so it starts from the oldest holding in that gain and not
    // from one left out for its currency or for having no live price.
    let spyReturnPct = null;
    const earliest = rows
      .filter((row) => row.currency === 'USD' && row.value != null && row.openedAt)
      .reduce((min, row) => (!min || row.openedAt < min ? row.openedAt : min), null);
    if (earliest) {
      try {
        const history = await fetchYahooHistory('SPY', pickSpyRange(earliest), '1d');
        const valid = history.filter(hasClose);
        // No session since the open date yet means no return to show.
        const start = valid.find((r) => sessionDate(r) >= earliest);
        if (start) spyReturnPct = ((valid.at(-1).close - start.close) / start.close) * 100;
      } catch (err) {
        console.warn('SPY benchmark unavailable:', err.message);
      }
    }

    const inDollars = rows.length - excludedFromTotals;
    const hasPriced = inDollars > unpricedCount;
    res.json({
      rows,
      summary: {
        totalCost: inDollars || !rows.length ? totalCost : null,
        totalValue: hasPriced ? pricedValue : null,
        totalPnl: hasPriced ? pricedValue - pricedCost : null,
        totalPnlPct: hasPriced && pricedCost > 0 ? ((pricedValue - pricedCost) / pricedCost) * 100 : null,
        unpricedCount,
        excludedFromTotals,
        spyReturnPct,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { symbol, shares, costBasis, openedAt } = req.body ?? {};
    if (typeof symbol !== 'string' || !symbol.trim()) {
      return res.status(400).json({ error: 'Symbol is required.' });
    }
    const parsedShares = Number(shares);
    const parsedCost = Number(costBasis);
    if (!Number.isFinite(parsedShares) || parsedShares <= 0) {
      return res.status(400).json({ error: 'Shares must be a positive number.' });
    }
    if (!Number.isFinite(parsedCost) || parsedCost <= 0) {
      return res.status(400).json({ error: 'Cost basis must be a positive price per share.' });
    }
    const openDate = /^\d{4}-\d{2}-\d{2}$/.test(openedAt) ? openedAt : null;
    // Somewhere it can already be tomorrow, so allow the latest date in use on Earth (UTC+14).
    const latestDate = new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);
    if (openDate && openDate > latestDate) {
      return res.status(400).json({ error: 'Open date cannot be in the future.' });
    }

    const row = {
      user_id: req.user.id,
      symbol: symbol.trim().toUpperCase(),
      shares: parsedShares,
      cost_basis: parsedCost,
    };
    if (openDate) row.opened_at = openDate;

    const { data, error } = await supabaseAdmin.from('positions').insert(row).select().single();
    if (error) throw error;
    res.status(201).json({ position: data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const { shares, costBasis } = req.body ?? {};
    const parsedShares = Number(shares);
    const parsedCost = Number(costBasis);
    if (!Number.isFinite(parsedShares) || parsedShares <= 0) {
      return res.status(400).json({ error: 'Shares must be a positive number.' });
    }
    if (!Number.isFinite(parsedCost) || parsedCost <= 0) {
      return res.status(400).json({ error: 'Cost basis must be a positive price per share.' });
    }

    const { data, error } = await supabaseAdmin
      .from('positions')
      .update({ shares: parsedShares, cost_basis: parsedCost })
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
      .select()
      .single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Position not found.' });
    res.json({ position: data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { error } = await supabaseAdmin
      .from('positions')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id);
    if (error) throw error;
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
