import { describe, expect, it } from 'vitest';
import { orderAmount, orderProblem, orderWords, readOrder, statusWords } from '../../frontend/src/utils/trading.js';

describe('a paper order', () => {
  it('is read from the form as it will be sent and shown', () => {
    expect(readOrder({ symbol: ' aapl ', side: 'buy', qty: '10' })).toEqual({ order: { symbol: 'AAPL', side: 'buy', qty: 10 } });
    expect(orderWords({ symbol: 'AAPL', side: 'buy', qty: 10 })).toBe('Buy 10 AAPL');
    expect(orderWords({ symbol: 'BTC/USD', side: 'sell', qty: 0.00025 })).toBe('Sell 0.00025 BTC/USD');
    expect(orderWords({ symbol: 'MSFT', side: 'sell', qty: 12500 })).toBe('Sell 12,500 MSFT');
  });

  it('is not made from a missing symbol or an impossible quantity', () => {
    expect(readOrder({ symbol: ' ', side: 'buy', qty: '1' })).toEqual({ problem: 'Enter a ticker.' });
    for (const qty of ['', '0', '-3', 'ten', '0.0000000001']) {
      expect(readOrder({ symbol: 'AAPL', side: 'buy', qty })).toEqual({ problem: 'Enter a quantity above zero, with at most 9 decimals.' });
    }
  });

  it('is sent with the same quantity that was confirmed', () => {
    const { order } = readOrder({ symbol: 'AAPL', side: 'buy', qty: '1.23456789012' });
    expect(order.qty).toBe(1.23456789);
    expect(orderWords(order)).toBe('Buy 1.23456789 AAPL');
  });
});

describe('an order that failed', () => {
  const order = { symbol: 'AAPL', side: 'buy', qty: 10 };

  it('was not placed when it was refused', () => {
    expect(orderProblem(order, { status: 400, message: 'insufficient buying power' })).toBe('Not placed: Buy 10 AAPL. insufficient buying power');
  });

  it('may have been placed after a lost connection or a server error', () => {
    for (const status of [undefined, 500, 502, 504]) {
      const text = orderProblem(order, { status, message: 'Request failed' });
      expect(text).toContain('not known whether "Buy 10 AAPL" was placed');
      expect(text).not.toContain('Not placed');
    }
  });
});

describe('orders at the broker', () => {
  it('have their status in words', () => {
    expect(statusWords('partially_filled')).toBe('Partly filled');
    expect(statusWords('filled')).toBe('Filled');
    expect(statusWords('done_for_day')).toBe('Done for day');
    expect(statusWords(undefined)).toBe('Status not given');
  });

  it('show an amount of money when they were placed for one', () => {
    expect(orderAmount({ qty: '2.5', notional: null })).toBe('2.5');
    expect(orderAmount({ qty: null, notional: '500' })).toBe('$500.00');
    expect(orderAmount({ qty: null, notional: null })).toBe('--');
  });
});
