// Pure alert-rule evaluation. Callers supply the market context; this module
// decides whether a rule fires and what state to remember for next run.

import { confirmedState, computeConvictionScore, priceText } from './computeSignals.js';
import { calculateRSI, ema } from './indicators.js';
import { isFinishedSession } from './tradingDays.js';

export const RULE_TYPES = ['price_above', 'price_below', 'rsi_overbought', 'rsi_oversold', 'conviction_flip'];

function convictionPolarity(label) {
  const normalized = String(label ?? '').toLowerCase();
  if (normalized.includes('buy') || normalized === 'bullish') return 'bullish';
  if (normalized.includes('sell') || normalized === 'bearish') return 'bearish';
  return 'neutral';
}

export function buildAlertContext(history) {
  const latest = history.findLast((row) => Number(row.close) > 0);
  return {
    close: latest ? Number(latest.close) : null,
    currency: latest?.currency ?? null,
    sessionFinished: Boolean(latest) && isFinishedSession(latest),
    rsiSeries: ema(calculateRSI(history), 3),
    conviction: computeConvictionScore(history),
  };
}

// Returns { triggered, message, newState } — newState persists as alerts.last_state.
// Level rules are edge-triggered against last_state: a standing condition fires
// once on entry, not one event per cron run forever.
export function evaluateAlertRule(alert, context) {
  const { close, currency, sessionFinished, rsiSeries, conviction } = context;
  const lastPrice = () => `${alert.symbol} ${sessionFinished ? 'closed at' : 'last price'} ${priceText(close, currency)}`;
  const threshold = alert.threshold != null ? Number(alert.threshold) : null;
  const lastState = alert.last_state ?? null;

  const edge = (met, onState, offState, message) => ({
    triggered: met && lastState !== onState,
    newState: met ? onState : offState,
    message,
  });

  switch (alert.rule_type) {
    case 'price_above': {
      if (close == null || threshold == null) return { triggered: false };
      return edge(
        close > threshold, 'above', 'below',
        `${lastPrice()}, above your ${priceText(threshold, currency)} level.`,
      );
    }
    case 'price_below': {
      if (close == null || threshold == null) return { triggered: false };
      return edge(
        close < threshold, 'below', 'above',
        `${lastPrice()}, below your ${priceText(threshold, currency)} level.`,
      );
    }
    case 'rsi_overbought': {
      return edge(
        confirmedState(rsiSeries, (v) => v >= 70), 'overbought', 'normal',
        `${alert.symbol} RSI has held overbought (≥70) for 2+ sessions.`,
      );
    }
    case 'rsi_oversold': {
      return edge(
        confirmedState(rsiSeries, (v) => v <= 30), 'oversold', 'normal',
        `${alert.symbol} RSI has held oversold (≤30) for 2+ sessions.`,
      );
    }
    case 'conviction_flip': {
      if (!conviction || conviction.insufficientData) return { triggered: false };
      const previous = alert.last_state == null ? null : convictionPolarity(alert.last_state);
      const current = convictionPolarity(conviction.label);
      const flipped = (previous === 'bullish' && current === 'bearish')
        || (previous === 'bearish' && current === 'bullish');
      const score = `${conviction.score >= 0 ? '+' : ''}${conviction.score.toFixed(2)}`;
      return {
        triggered: flipped,
        message: `${alert.symbol} signal score turned from ${current === 'bearish' ? 'buy to sell' : 'sell to buy'}: ${score} (${conviction.label}).`,
        // A neutral spell keeps the last side, so buy, neutral, sell is still a turn.
        newState: current === 'neutral' ? previous : current,
      };
    }
    default:
      return { triggered: false };
  }
}
