import express from 'express';
import { requireAuth } from '../utils/authMiddleware.js';
import { orderLimiter } from '../utils/rateLimits.js';
import { sendServerError } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const router = express.Router();
router.use(requireAuth);

const ALPACA_WAIT_MS = 10_000;
const UNREACHABLE = 'Alpaca could not be reached. Please try again.';

/** Alpaca's answer, or null when the connection failed or took too long. */
async function askAlpaca(url, options) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(ALPACA_WAIT_MS) });
  } catch (error) {
    console.warn('No answer from Alpaca:', error.name);
    return null;
  }
}

function alpacaBase(isPaper) {
  return isPaper ? 'https://paper-api.alpaca.markets' : 'https://api.alpaca.markets';
}

function alpacaHeaders(keyId, secretKey) {
  return {
    'APCA-API-KEY-ID': keyId,
    'APCA-API-SECRET-KEY': secretKey,
    'Content-Type': 'application/json',
  };
}

async function getConnection(userId) {
  const { data, error } = await supabaseAdmin
    .from('broker_connections')
    .select('key_id, secret_key, is_paper, broker')
    .eq('user_id', userId)
    .eq('broker', 'alpaca')
    .single();
  if (error && error.code !== 'PGRST116') throw error;
  return data ?? null;
}

// Lightweight connection status check — avoids the 404 + full portfolio fetch.
router.get('/connect', async (req, res) => {
  try {
    const conn = await getConnection(req.user.id);
    if (!conn) return res.json({ connected: false });
    res.json({ connected: true, isPaper: conn.is_paper });
  } catch (error) {
    sendServerError(res, error);
  }
});

// Connect or update Alpaca credentials
router.put('/connect', async (req, res) => {
  const { keyId, secretKey, isPaper = true } = req.body ?? {};
  // One word of plain characters, which is all an HTTP header takes.
  const isKey = (value) => typeof value === 'string' && /^[!-~]{1,200}$/.test(value.trim());
  if (!isKey(keyId) || !isKey(secretKey) || typeof isPaper !== 'boolean') {
    return res.status(400).json({ error: 'A key ID and a secret key from Alpaca are required.' });
  }

  try {
    // Verify credentials before saving — fail fast with a clear message.
    const verifyRes = await askAlpaca(`${alpacaBase(isPaper)}/v2/account`, {
      headers: alpacaHeaders(keyId.trim(), secretKey.trim()),
    });
    if (!verifyRes) return res.status(502).json({ error: UNREACHABLE });
    if (!verifyRes.ok) {
      const body = await verifyRes.json().catch(() => null);
      return res.status(400).json({ error: body?.message ?? 'Invalid Alpaca credentials.' });
    }

    const { error } = await supabaseAdmin.from('broker_connections').upsert(
      { user_id: req.user.id, broker: 'alpaca', key_id: keyId.trim(), secret_key: secretKey.trim(), is_paper: isPaper },
      { onConflict: 'user_id,broker' },
    );
    if (error) throw error;
    res.json({ connected: true, isPaper });
  } catch (error) {
    sendServerError(res, error);
  }
});

// A list Alpaca did not deliver is null, so it cannot be mistaken for an empty one.
async function fetchList(url, headers) {
  const response = await askAlpaca(url, { headers });
  const list = response?.ok ? await response.json().catch(() => null) : null;
  return Array.isArray(list) ? list : null;
}

// Fetch Alpaca account, positions, and recent orders in parallel
router.get('/portfolio', async (req, res) => {
  try {
    const conn = await getConnection(req.user.id);
    if (!conn) return res.status(404).json({ error: 'No Alpaca account connected.' });

    const base = alpacaBase(conn.is_paper);
    const hdrs = alpacaHeaders(conn.key_id, conn.secret_key);
    const [accountRes, positions, orders] = await Promise.all([
      askAlpaca(`${base}/v2/account`, { headers: hdrs }),
      fetchList(`${base}/v2/positions`, hdrs),
      fetchList(`${base}/v2/orders?status=all&limit=25&direction=desc`, hdrs),
    ]);

    const account = await accountRes?.json().catch(() => null);
    if (!accountRes || (accountRes.ok && !account)) return res.status(502).json({ error: UNREACHABLE });
    if (!accountRes.ok) return res.status(400).json({ error: account?.message ?? 'Alpaca account fetch failed.' });

    const errors = {};
    if (!positions) errors.positions = 'Could not load positions from Alpaca.';
    if (!orders) errors.orders = 'Could not load orders from Alpaca.';
    res.json({ account, positions, orders, isPaper: conn.is_paper, errors });
  } catch (err) {
    sendServerError(res, err);
  }
});

const MAX_QTY = 1_000_000_000;

// Place a paper market order
router.post('/order', orderLimiter, async (req, res) => {
  const { symbol, side, qty } = req.body ?? {};
  // Alpaca writes a coin as BTC/USD.
  if (typeof symbol !== 'string' || !/^[A-Z0-9./^=-]{1,20}$/i.test(symbol.trim())) {
    return res.status(400).json({ error: 'A valid symbol is required.' });
  }
  if (!['buy', 'sell'].includes(side)) return res.status(400).json({ error: "side must be 'buy' or 'sell'." });
  const parsedQty = typeof qty === 'number' || (typeof qty === 'string' && qty.trim()) ? Number(qty) : NaN;
  // Alpaca counts nine decimals. Written out, because it does not read 1e-7.
  const quantity = parsedQty <= MAX_QTY ? parsedQty.toFixed(9).replace(/\.?0+$/, '') : '';
  if (!(Number(quantity) > 0)) {
    return res.status(400).json({ error: 'qty must be a positive number.' });
  }

  try {
    const conn = await getConnection(req.user.id);
    if (!conn) return res.status(404).json({ error: 'No Alpaca account connected.' });
    if (!conn.is_paper) return res.status(403).json({ error: 'Live trading is not enabled in this version. Use a paper account.' });

    const base = alpacaBase(conn.is_paper);
    const hdrs = alpacaHeaders(conn.key_id, conn.secret_key);
    const orderRes = await askAlpaca(`${base}/v2/orders`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({
        symbol: symbol.trim().toUpperCase(),
        qty: quantity,
        side,
        type: 'market',
        time_in_force: 'day',
      }),
    });
    const order = await orderRes?.json().catch(() => null);
    // Only a 4xx is a refusal. Without an answer, or after a 5xx or a success that cannot be read, the order may exist.
    if (!orderRes || orderRes.status >= 500 || (orderRes.ok && !order)) {
      return res.status(502).json({ error: 'Alpaca did not confirm this order. It may have been placed, so check your recent orders before you send it again.' });
    }
    if (!orderRes.ok) return res.status(400).json({ error: order?.message ?? 'Order rejected by Alpaca.' });
    res.status(201).json({ order });
  } catch (err) {
    sendServerError(res, err);
  }
});

// Disconnect (delete stored credentials)
router.delete('/connect', async (req, res) => {
  try {
    const { error } = await supabaseAdmin
      .from('broker_connections')
      .delete()
      .eq('user_id', req.user.id)
      .eq('broker', 'alpaca');
    if (error) throw error;
    res.json({ disconnected: true });
  } catch (error) {
    sendServerError(res, error);
  }
});

export default router;
