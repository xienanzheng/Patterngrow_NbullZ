import { describe, expect, it } from 'vitest';
import { ALERT_RULES, eventText, readAlert, ruleText } from '../../frontend/src/utils/alerts.js';
import { readHolding, splitText, totalsNotes } from '../../frontend/src/utils/portfolio.js';
import { RULE_TYPES } from '../utils/alertRules.js';

describe('alert rules', () => {
  it('cover every rule the server knows, in words that say when they go off', () => {
    expect(ALERT_RULES.map((rule) => rule.value)).toEqual(RULE_TYPES);
    expect(ruleText({ rule_type: 'conviction_flip' })).toBe('Signal score turns from buy to sell, or back');
    expect(ruleText({ rule_type: 'rsi_overbought' })).toBe('RSI is 70 or higher for 2 sessions');
  });

  it('give a price without a currency, because an alert does not store one', () => {
    expect(ruleText({ rule_type: 'price_above', threshold: '1450.5' })).toBe('Price is above 1,450.50');
    expect(ruleText({ rule_type: 'price_below', threshold: 0.0725 })).toBe('Price is below 0.07250');
  });

  it('are read from the form', () => {
    expect(readAlert({ symbol: 'brk.b', ruleType: 'price_above', threshold: '500' })).toEqual({ alert: { symbol: 'BRK-B', ruleType: 'price_above', threshold: 500 } });
    expect(readAlert({ symbol: 'AAPL', ruleType: 'conviction_flip', threshold: '' })).toEqual({ alert: { symbol: 'AAPL', ruleType: 'conviction_flip' } });
    expect(readAlert({ symbol: '', ruleType: 'conviction_flip', threshold: '' }).problem).toBe('Enter a ticker.');
    expect(readAlert({ symbol: 'AAPL', ruleType: 'price_below', threshold: '0' }).problem).toBe('Enter a price above zero.');
  });

  it('that went off before the score had its name are shown with it', () => {
    expect(eventText('AAPL ensemble conviction flipped bullish → bearish (Sell, score -0.2).')).toBe('AAPL signal score turned from bullish to bearish (Sell, score -0.2).');
    expect(eventText('AAPL ensemble conviction flipped Medium Buy → Sell (score -0.2).')).toBe('AAPL signal score turned from Medium Buy to Sell (score -0.2).');
    expect(eventText('AAPL closed at 257.24, above your 250.00 level.')).toBe('AAPL closed at 257.24, above your 250.00 level.');
  });
});

describe('the portfolio totals', () => {
  it('say what they leave out', () => {
    expect(totalsNotes({ unpricedCount: 0, excludedFromTotals: 0 })).toEqual([]);
    expect(totalsNotes({ unpricedCount: 1, excludedFromTotals: 2 })).toEqual([
      '2 holdings in another currency are not in these totals.',
      '1 holding has no price right now. Its cost is counted, but the value and the gain leave it out.',
    ]);
  });

  it('say so when there is no holding in US dollars at all', () => {
    expect(totalsNotes({ unpricedCount: 0, excludedFromTotals: 1, totalCost: null })).toEqual(['1 holding in another currency is not in these totals.']);
  });
});

describe('a holding', () => {
  it('is read from the form', () => {
    expect(readHolding({ symbol: ' brk.b', shares: '2', costBasis: '410.5', openedAt: '' })).toEqual({ holding: { symbol: 'BRK-B', shares: 2, costBasis: 410.5, openedAt: undefined } });
    expect(readHolding({ symbol: '', shares: '2', costBasis: '1' }).problem).toBe('Enter a ticker.');
    expect(readHolding({ symbol: 'AAPL', shares: '0', costBasis: '1' }).problem).toBe('Enter the number of shares and what one cost, both above zero.');
  });

  it('shows the dates of a split notice the way every other date is shown', () => {
    expect(splitText('Split listed after you saved this: 4 for 1 on 2026-08-31. Check your shares and cost per share.'))
      .toBe('Split listed after you saved this: 4 for 1 on Aug 31, 2026. Check your shares and cost per share.');
  });
});
