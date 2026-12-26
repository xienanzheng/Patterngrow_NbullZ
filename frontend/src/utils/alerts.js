// The words and checks of the Alerts tab.
import { normalizeTicker } from './dashboardState.js';
import { formatPrice } from './format.js';

export const ALERT_RULES = [
  { value: 'price_above', label: 'Price is above', needsPrice: true },
  { value: 'price_below', label: 'Price is below', needsPrice: true },
  { value: 'rsi_overbought', label: 'RSI is 70 or higher for 2 sessions' },
  { value: 'rsi_oversold', label: 'RSI is 30 or lower for 2 sessions' },
  { value: 'conviction_flip', label: 'Signal score turns from buy to sell, or back' },
];

export const ruleOf = (type) => ALERT_RULES.find((rule) => rule.value === type);

/** When a saved alert goes off. Its price has no currency, because an alert does not store one. */
export function ruleText({ rule_type: type, threshold }) {
  const rule = ruleOf(type);
  if (!rule) return type;
  return rule.needsPrice ? `${rule.label} ${formatPrice(Number(threshold))}` : rule.label;
}

/** The alert as it would be saved, or what is wrong with the form. */
export function readAlert({ symbol, ruleType, threshold }) {
  const ticker = normalizeTicker(symbol);
  if (!ticker) return { problem: 'Enter a ticker.' };
  if (!ruleOf(ruleType).needsPrice) return { alert: { symbol: ticker, ruleType } };
  return Number(threshold) > 0
    ? { alert: { symbol: ticker, ruleType, threshold: Number(threshold) } } : { problem: 'Enter a price above zero.' };
}

/** Messages are stored as they were written, some of them before the score was called a signal score. */
export const eventText = (message) => message.replace(/ensemble conviction flipped (.+?) → /, 'signal score turned from $1 to ');
