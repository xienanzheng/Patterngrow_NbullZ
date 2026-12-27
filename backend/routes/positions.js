import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { hasClose, sessionDate } from '../utils/backtesting.js';
import { coinCurrency } from '../utils/coin.js';
import { fetchQuote, fetchYahooHistory, majorCurrency, normalizeSymbol } from '../utils/marketData.js';
import { portfolioLimiter } from '../utils/rateLimits.js';
import { createRequestCache } from '../utils/requestCache.js';
import { sendServerError } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const router = express.Router();

router.use(requireAuth);

const QUOTE_CAP = 30;
const HOUR_MS = 3_600_000;

function priceInMajorUnit(symbol, quote) {
  const price = quote?.regularMarketPrice ?? null;
  const major = majorCurrency(quote?.currency);
  if (major) return { currency: major, price: price == null ? null : price / 100 };
  // Without a quote the name has to do. Yahoo adds a suffix (.TO, .L) to every listing outside
  // the US, and a coin names its currency.
  const name = normalizeSymbol(symbol);
  const fromName = /^[A-Z]{1,5}(-[A-Z]{1,2})?$/.test(name) ? 'USD' : coinCurrency(name);
  return { currency: quote?.currency ?? fromName ?? null, price };
}

// Costs saved before prices were converted from pence are a hundred times too high. They are never changed here.
const HUNDREDTHS = { GBP: 'pence', ZAR: 'cents', ILS: 'agorot' };
function costNotice(costBasis, price, quote) {
  const major = majorCurrency(quote?.currency);
  if (!major || !(price > 0) || !(costBasis / price >= 20)) return null;
  return `This cost may be in ${HUNDREDTHS[major]}. The price here is in ${major}. If so, press Edit and divide the cost by 100.`;
}

const splitCache = createRequestCache();

/** Every known split of a symbol as `{ date, day, ratio }`; empty when they cannot be read. */
async function loadSplits(symbol) {
  try {
    return await splitCache(symbol, async () => {
      const history = await fetchYahooHistory(symbol, '10y', '1mo');
      return (history.splits ?? []).map((split) => ({ ...split, day: sessionDate({ ...history.at(-1), date: split.date }) }));
    }, () => HOUR_MS);
  } catch (err) {
    console.warn('Splits unavailable for position', symbol, err.message);
    return [];
  }
}

const splitTerms = ({ ratio, day }) => {
  const count = (value) => Number(value.toFixed(4));
  return `${ratio >= 1 ? `${count(ratio)} for 1` : `1 for ${count(1 / ratio)}`} on ${day}`;
};

// Prices are adjusted for splits; a saved number of shares is not, and is never changed here.
function splitNotice(position, splits) {
  const saved = Date.parse(position.updated_at ?? position.created_at);
  const since = splits.filter((split) => Date.parse(split.date) > saved);
  if (!since.length) return null;
  return `Split${since.length > 1 ? 's' : ''} listed after you saved this: ${since.map(splitTerms).join(', ')}. Check your shares and cost per share.`;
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
    const notFound = new Set();
    const splits = {};
    await Promise.all(symbols.flatMap((symbol) => [
      (async () => {
        try {
          quotes[symbol] = await fetchQuote(symbol);
        } catch (err) {
          console.warn('Quote unavailable for position', symbol, err.message);
          quotes[symbol] = null;
          if (err.code === 'SYMBOL_NOT_FOUND') notFound.add(symbol);
        }
      })(),
      (async () => { splits[symbol] = await loadSplits(symbol); })(),
    ]));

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
        notFound: notFound.has(p.symbol),
        cost,
        value,
        pnl: value != null ? value - cost : null,
        pnlPct: value != null && cost > 0 ? ((value - cost) / cost) * 100 : null,
        splitNotice: splitNotice(p, splits[p.symbol] ?? []),
        costNotice: costNotice(costBasis, price, quotes[p.symbol]),
      };
    });

    // SPY shown beside the gain, so it starts from the oldest holding in that gain and not
    // from one left out for its currency or for having no live price.
    let spyReturnPct = null;
    let spyNote = null; // why there is no return
    const inGain = rows.filter((row) => row.currency === 'USD' && row.value != null);
    const earliest = inGain.filter((row) => row.openedAt)
      .reduce((min, row) => (!min || row.openedAt < min ? row.openedAt : min), null);
    if (!earliest) {
      spyNote = inGain.length ? 'Needs a purchase date on at least one holding.' : 'Needs a US dollar holding with a price.';
    } else {
      try {
        const history = await fetchYahooHistory('SPY', pickSpyRange(earliest), '1d');
        const valid = history.filter(hasClose);
        // No session since the open date yet means no return to show.
        const start = valid.find((r) => sessionDate(r) >= earliest);
        if (start) spyReturnPct = ((valid.at(-1).close - start.close) / start.close) * 100;
        else spyNote = 'No trading day since the purchase date yet.';
      } catch (err) {
        console.warn('SPY benchmark unavailable:', err.message);
        spyNote = 'SPY prices could not be loaded.';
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
        spyNote,
      },
    });
  } catch (error) {
    sendServerError(res, error);
  }
});

const dateAtOffset = (hours) => new Date(Date.now() + hours * HOUR_MS).toISOString().slice(0, 10);

/** Today at the exchange of a symbol, or `null` when its time zone cannot be read. */
async function exchangeToday(symbol) {
  try {
    const latest = (await fetchYahooHistory(symbol, '5d', '1d')).at(-1);
    return latest?.exchangeTimezone
      ? sessionDate({ date: new Date().toISOString(), datePrecision: 'timestamp', exchangeTimezone: latest.exchangeTimezone })
      : null;
  } catch (err) {
    console.warn('Exchange time zone unavailable for', symbol, err.message);
    return null;
  }
}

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
    // UTC+14 is the first place on Earth to reach a date and UTC-12 the last. In between, it depends on the exchange.
    if (openDate && openDate > dateAtOffset(14)) {
      return res.status(400).json({ error: 'Open date cannot be in the future.' });
    }
    if (openDate && openDate > dateAtOffset(-12)) {
      const today = await exchangeToday(symbol);
      if (today && openDate > today) {
        return res.status(400).json({ error: `Open date cannot be after today at the exchange, ${today}.` });
      }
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
    sendServerError(res, error);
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

    const save = (values) => supabaseAdmin
      .from('positions')
      .update(values)
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
      .select()
      .single();
    const numbers = { shares: parsedShares, cost_basis: parsedCost };
    // The numbers are as of now, so a split notice for the old ones is over.
    let { data, error } = await save({ ...numbers, updated_at: new Date().toISOString() });
    // PGRST204: this table has no updated_at yet (backend/sql/features.sql adds it). The notice stays until it has.
    if (error?.code === 'PGRST204') ({ data, error } = await save(numbers));
    // PGRST116: no such row, or not this user's.
    if (error?.code === 'PGRST116') return res.status(404).json({ error: 'This holding no longer exists.' });
    if (error) throw error;
    res.json({ position: data });
  } catch (error) {
    sendServerError(res, error);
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
    sendServerError(res, error);
  }
});

export default router;
