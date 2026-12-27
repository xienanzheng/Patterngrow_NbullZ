import crypto from 'crypto';
import express from 'express';
import { buildAlertContext, evaluateAlertRule, RULE_TYPES } from '../utils/alertRules.js';
import { requireAuth } from '../utils/authMiddleware.js';
import { backtestStrategy } from '../utils/backtesting.js';
import { loadModelHistory, priceText, rangeText } from '../utils/computeSignals.js';
import { normalizeSymbol } from '../utils/marketData.js';
import { ownerIds } from '../utils/owners.js';
import { predictFuturePrices } from '../utils/predictions.js';
import { sendServerError } from '../utils/routeErrors.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const router = express.Router();

const RUN_SYMBOL_CAP = 40;

function verifyCronSecret(req) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.authorization ?? '';
  const expected = `Bearer ${secret}`;
  const headerBuf = Buffer.from(header);
  const expectedBuf = Buffer.from(expected);
  return secret && headerBuf.length === expectedBuf.length && crypto.timingSafeEqual(headerBuf, expectedBuf);
}

/** Resolves to whether Telegram accepted the message. Never rejects. */
async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) console.warn('Telegram refused the message: HTTP', response.status);
    return response.ok;
  } catch (err) {
    console.warn('Telegram notification failed:', err.message);
    return false;
  }
}

// Cron entrypoint — authenticated by CRON_SECRET, not a user token.
// Vercel cron sends `Authorization: Bearer ${CRON_SECRET}` automatically
// and invokes with GET; POST kept for manual triggering.
const runAlerts = async (req, res) => {
  if (!verifyCronSecret(req)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { data: alerts, error } = await supabaseAdmin
      .from('alerts')
      .select('*')
      .eq('active', true)
      .order('created_at', { ascending: true });
    if (error) throw error;
    if (!alerts?.length) return res.json({ evaluated: 0, triggered: 0 });

    const bySymbol = new Map();
    alerts.forEach((alert) => {
      const key = alert.symbol.toUpperCase();
      if (!bySymbol.has(key)) bySymbol.set(key, []);
      bySymbol.get(key).push(alert);
    });

    const symbols = [...bySymbol.keys()].slice(0, RUN_SYMBOL_CAP);
    const owners = ownerIds();
    const isOwner = (alert) => !owners.length || owners.includes(alert.user_id);
    let evaluated = 0;
    let triggered = 0;

    for (const symbol of symbols) {
      let context;
      try {
        context = buildAlertContext((await loadModelHistory(symbol)).history);
      } catch (err) {
        console.warn('Alert run: no data for', symbol, err.message);
        continue;
      }

      for (const alert of bySymbol.get(symbol)) {
        evaluated += 1;
        const outcome = evaluateAlertRule(alert, context);
        const updates = {};
        if (outcome.newState !== undefined) updates.last_state = outcome.newState;

        if (outcome.triggered) {
          const { error: eventError } = await supabaseAdmin.from('alert_events').insert({
            alert_id: alert.id,
            user_id: alert.user_id,
            symbol: alert.symbol,
            rule_type: alert.rule_type,
            message: outcome.message,
          });
          if (eventError) {
            // Do not advance state: the next run must be able to retry the lost event.
            console.warn('alert_events insert failed:', eventError.message);
            continue;
          }
          triggered += 1;
          updates.last_triggered_at = new Date().toISOString();
          if (isOwner(alert)) await sendTelegram(`<b>${alert.symbol} Alert</b>\n${outcome.message}`);
        }

        if (Object.keys(updates).length) {
          const { error: updateError } = await supabaseAdmin.from('alerts').update(updates).eq('id', alert.id);
          if (updateError) console.warn('alerts update failed:', updateError.message);
        }
      }
    }

    res.json({
      evaluated,
      triggered,
      symbols: symbols.length,
      skippedSymbols: Math.max(0, bySymbol.size - symbols.length),
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

router.get('/run', runAlerts);
router.post('/run', runAlerts);

const SUMMARY_SYMBOL_CAP = 20;

function formatSignalLabel(signal) {
  const map = {
    buy_strong: 'Strong Buy', buy_medium: 'Medium Buy', buy_weak: 'Buy',
    sell_strong: 'Strong Sell', sell_medium: 'Medium Sell', sell_weak: 'Sell',
    hold: 'Neutral',
  };
  return map[signal] ?? signal;
}

function convictionEmoji(label) {
  if (!label) return '⚪';
  const l = label.toLowerCase();
  if (l === 'strong buy') return '🟢🟢';
  if (l === 'medium buy') return '🟢';
  if (l === 'buy') return '🔵';
  if (l === 'neutral') return '⚪';
  if (l === 'sell') return '🔴';
  if (l === 'medium sell') return '🔴';
  if (l === 'strong sell') return '🔴🔴';
  return '⚪';
}

// Returns the last committed signal row from DB (the locked-in state).
async function getLastCommittedSignal(symbol) {
  const { data, error } = await supabaseAdmin
    .from('watchlist_signals')
    .select('signal_date, signal, price')
    .eq('symbol', symbol)
    .order('signal_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error('Stored signal history is unavailable.');
  return data ?? null;
}

// Pure helper: filters history+signals down to the rows that represent a genuine
// direction change from the last committed state. No DB access — easy to unit-test.
// Rules:
//   • Only dates strictly after lastCommitted.signal_date are candidates.
//   • A buy signal while already long (lastDir=buy) is noise — skip it.
//   • A sell signal while flat (lastDir≠buy) has nothing to exit — skip it.
export function filterNewSignalRows(history, signals, lastCommitted) {
  const lastDate = lastCommitted?.signal_date ?? null;
  let lastDir = lastCommitted?.signal?.startsWith('buy') ? 'buy'
    : lastCommitted?.signal?.startsWith('sell') ? 'sell' : null;

  const rows = [];
  for (let i = 0; i < history.length; i++) {
    const s = signals[i];
    if (!s || s.numericSignal === 0) continue;
    const dateStr = history[i].date ?? history[i].t ?? null;
    if (!dateStr) continue;
    const signalDate = new Date(dateStr).toISOString().slice(0, 10);
    if (lastDate && signalDate <= lastDate) continue;

    const newDir = s.signal.startsWith('buy') ? 'buy' : s.signal.startsWith('sell') ? 'sell' : null;
    if (!newDir) continue;                            // skip hold signals
    if (newDir === lastDir) continue;                 // already in this direction
    if (newDir === 'sell' && lastDir !== 'buy') continue; // nothing to exit

    rows.push({ signalDate, signal: s.signal, close: history[i].close });
    // Advance through every accepted historical event in a catch-up batch.
    // Keeping the initial direction would omit intervening opposite events.
    lastDir = newDir;
  }
  return rows;
}

// Persist signals that represent a genuine direction change from the last
// committed state. Rules:
//   • Only dates strictly after lastCommittedDate are candidates.
//   • A buy signal while already long (lastDir=buy) is noise — skip it.
//   • A sell signal while flat (lastDir≠buy) has nothing to exit — skip it.
//   • ON CONFLICT DO NOTHING guards against duplicate runs on the same day.
async function persistNewSignals(symbol, history, signals, lastCommitted) {
  const filtered = filterNewSignalRows(history, signals, lastCommitted);
  if (!filtered.length) return;
  const rows = filtered.map(({ signalDate, signal, close }) => ({
    symbol, signal_date: signalDate, signal, price: Number(close),
  }));
  const { error } = await supabaseAdmin.from('watchlist_signals').upsert(rows, { onConflict: 'symbol,signal_date', ignoreDuplicates: true });
  if (error) throw new Error('Signal history could not be recorded.');
}

function formatLastSignal(row, currency) {
  if (!row) return null;
  const action = row.signal.startsWith('buy') ? 'Buy' : 'Sell';
  const strength = formatSignalLabel(row.signal);
  // signal_date is a date alone, which reads as midnight UTC.
  const date = new Date(row.signal_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${action} (${strength}) @ ${priceText(Number(row.price), currency)} on ${date}`;
}

// Pure function: maps the 7-tier conviction label to a 4-state recommended action.
// Depends on current position (lastDir) to make direction-aware recommendations.
export function recommendedAction(convictionLabel, lastDir) {
  const inLong = lastDir === 'buy';
  const label = convictionLabel?.toLowerCase() ?? 'neutral';
  if (inLong && (label === 'sell' || label === 'medium sell' || label === 'strong sell')) return 'consider_sell';
  if (inLong) return 'hold_long';
  if (!inLong && (label === 'buy' || label === 'medium buy' || label === 'strong buy')) return 'consider_buy';
  return 'hold_flat';
}

// Best-effort write: upserts one row to decision_log for today.
// ON CONFLICT DO NOTHING (ignoreDuplicates) means the first write wins if the
// cron fires twice in a single day.
async function writeDecisionLog(symbol, conviction, lastCommitted) {
  if (conviction.insufficientData) return; // No score was calculated, so there is no rating to keep.
  try {
    const today = new Date().toISOString().slice(0, 10);
    const lastDir = lastCommitted?.signal?.startsWith('buy') ? 'buy'
      : lastCommitted?.signal?.startsWith('sell') ? 'sell' : null;
    const row = {
      symbol,
      decision_date: today,
      conviction_label: conviction.label,
      conviction_score: conviction?.score ?? null,
      votes: conviction?.votes ?? null,
      last_signal: lastCommitted?.signal ?? null,
      last_signal_date: lastCommitted?.signal_date ?? null,
      last_signal_price: lastCommitted?.price != null ? Number(lastCommitted.price) : null,
      recommended_action: recommendedAction(conviction?.label, lastDir),
    };
    const { error } = await supabaseAdmin
      .from('decision_log')
      .upsert(row, { onConflict: 'symbol,decision_date', ignoreDuplicates: true });
    if (error) console.warn('decision_log write skipped:', error.message);
  } catch (err) {
    console.warn('decision_log write failed:', err.message);
  }
}

const runDailySummary = async (req, res) => {
  if (!verifyCronSecret(req)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const owners = ownerIds();
    const all = supabaseAdmin.from('watchlists').select('symbol');
    const { data: wl, error: wlError } = await (owners.length ? all.in('user_id', owners) : all);
    if (wlError) throw wlError;

    const followed = [...new Set((wl ?? []).map((r) => normalizeSymbol(r.symbol)))].sort();
    const symbols = followed.slice(0, SUMMARY_SYMBOL_CAP);
    if (!symbols.length) return res.json({ sent: false, reason: 'watchlist is empty' });

    const rows = await Promise.all(
      symbols.map(async (symbol) => {
        try {
          const { history, changePercent } = await loadModelHistory(symbol);
          const context = buildAlertContext(history);
          const { signals } = backtestStrategy(history, 'sma');
          const latest = history.at(-1);
          // State-machine: load committed state, then advance it with new bars only.
          const lastCommitted = await getLastCommittedSignal(symbol);
          await persistNewSignals(symbol, history, signals, lastCommitted);
          // Re-read after potential new writes — DB is always the source of truth.
          const latest_committed = await getLastCommittedSignal(symbol);
          // Persist daily rating — non-blocking, best-effort.
          await writeDecisionLog(symbol, context.conviction, latest_committed);
          const lastSignal = formatLastSignal(latest_committed, latest?.currency);
          return {
            symbol,
            close: latest?.close ?? null,
            currency: latest?.currency,
            changePercent,
            conviction: context.conviction,
            range: rangeText(predictFuturePrices(history), latest?.currency),
            lastSignal,
          };
        } catch {
          return null;
        }
      }),
    );

    const valid = rows.filter(Boolean).sort((a, b) => (b.conviction?.score ?? 0) - (a.conviction?.score ?? 0));
    if (!valid.length) return res.json({ sent: false, reason: 'no data returned for any symbol' });

    const date = new Date().toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York',
    });

    const lines = valid.map((r) => {
      const price = r.close != null ? priceText(r.close, r.currency) : '—';
      const chg = r.changePercent != null
        ? `${r.changePercent >= 0 ? '+' : ''}${r.changePercent.toFixed(2)}%`
        : '—';
      const { label, score, insufficientData } = r.conviction;
      const rating = insufficientData ? 'not enough history' : `<b>${label}</b> (${score >= 0 ? '+' : ''}${score})`;
      const dot = convictionEmoji(insufficientData ? null : label);
      const lastSig = r.lastSignal ? `\n    ↳ Last signal: ${r.lastSignal}` : '';
      return `${dot} <b>${r.symbol}</b>  ${price}  ${chg}\n    Signal score: ${rating}\n    ${r.range}${lastSig}`;
    });

    const failed = symbols.filter((_, i) => !rows[i]);
    if (failed.length) lines.push(`Could not be loaded: ${failed.join(', ')}.`);
    const omitted = followed.length - symbols.length;
    if (omitted) lines.push(`${omitted} more on the watchlist. This message holds the first ${SUMMARY_SYMBOL_CAP} by ticker.`);

    const text = `<b>📊 Daily Watchlist — ${date}</b>\n\n${lines.join('\n\n')}`;
    const sent = await sendTelegram(text);

    res.json({
      sent,
      symbols: valid.length,
      ...(sent ? {} : { reason: 'Telegram is not set up or did not accept the message.' }),
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

router.get('/daily-summary', runDailySummary);
router.post('/daily-summary', runDailySummary);

router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const [alertsResult, eventsResult] = await Promise.all([
      supabaseAdmin.from('alerts').select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }),
      supabaseAdmin.from('alert_events').select('*').eq('user_id', req.user.id).order('triggered_at', { ascending: false }).limit(30),
    ]);
    if (alertsResult.error) throw alertsResult.error;
    if (eventsResult.error) throw eventsResult.error;
    res.json({ alerts: alertsResult.data ?? [], events: eventsResult.data ?? [] });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.post('/', async (req, res) => {
  try {
    const { symbol, ruleType, threshold } = req.body ?? {};
    if (typeof symbol !== 'string' || !symbol.trim()) {
      return res.status(400).json({ error: 'Symbol is required.' });
    }
    if (!RULE_TYPES.includes(ruleType)) {
      return res.status(400).json({ error: `ruleType must be one of: ${RULE_TYPES.join(', ')}` });
    }
    const needsThreshold = ruleType === 'price_above' || ruleType === 'price_below';
    const parsedThreshold = threshold != null ? Number(threshold) : null;
    if (needsThreshold && (!Number.isFinite(parsedThreshold) || parsedThreshold <= 0)) {
      return res.status(400).json({ error: 'A positive numeric threshold is required for price rules.' });
    }

    const { data, error } = await supabaseAdmin
      .from('alerts')
      .insert({
        user_id: req.user.id,
        symbol: normalizeSymbol(symbol),
        rule_type: ruleType,
        threshold: needsThreshold ? parsedThreshold : null,
      })
      .select()
      .single();
    if (error) throw error;
    res.status(201).json({ alert: data });
  } catch (error) {
    sendServerError(res, error);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { error } = await supabaseAdmin
      .from('alerts')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id);
    if (error) throw error;
    res.status(204).send();
  } catch (error) {
    sendServerError(res, error);
  }
});

router.post('/events/seen', async (req, res) => {
  try {
    const { error } = await supabaseAdmin
      .from('alert_events')
      .update({ seen: true })
      .eq('user_id', req.user.id)
      .eq('seen', false);
    if (error) throw error;
    res.status(204).send();
  } catch (error) {
    sendServerError(res, error);
  }
});

export default router;
