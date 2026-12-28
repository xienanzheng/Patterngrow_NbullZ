import { describe, expect, it } from 'vitest';
import { checkCash, checkHeld, checkInstrument, checkLimitPrice, checkLimits, checkShares, orderValue, priceMoved, readOrder } from '../brokers/orderRules.js';
import { fromBroker, usStock, withDot } from '../brokers/symbols.js';

const LIMIT = { symbol: 'AAPL', side: 'buy', quantity: 2, type: 'limit', limitPrice: 100 };
const MARKET = { ...LIMIT, type: 'market', limitPrice: null };
const read = (change) => readOrder({ ...LIMIT, ...change });

describe('symbols', () => {
  it.each(['A', 'AAPL', 'GOOGL', 'BRK-B'])('%s is a US stock', (symbol) => expect(usStock(symbol)).toBe(true));
  it.each(['RY.TO', 'BTC-USD', '^GSPC', 'EURUSD=X', 'TOOLONG', 'BRK.B', 'aapl', 'BRK-', '', ' AAPL', 'AAPL\n', null, 42, ['AAPL']])(
    '%j is not', (symbol) => expect(usStock(symbol)).toBe(false),
  );

  it('writes a share class with a dot for a broker', () => {
    expect(['BRK-B', 'AAPL'].map(withDot)).toEqual(['BRK.B', 'AAPL']);
  });

  it.each([
    ['BRK.B', 'BRK-B'], ['BRK/B', 'BRK-B'], ['BRK B', 'BRK-B'], ['BRK-B', 'BRK-B'], ['AAPL', 'AAPL'],
    ['BTC/USD', 'BTC-USD'], ['RY.TO', 'RY.TO'], // a coin and a foreign listing keep the names they have on this site
  ])('reads %s from a broker as %s', (theirs, ours) => expect(fromBroker(theirs)).toBe(ours));
});

describe('readOrder', () => {
  it('reads what was typed', () => {
    expect(readOrder({ symbol: ' brk-b ', side: 'sell', quantity: '10', type: 'limit', limitPrice: '412.5' }))
      .toEqual({ order: { symbol: 'BRK-B', side: 'sell', quantity: 10, type: 'limit', limitPrice: 412.5 } });
  });

  it('has no limit price for a market order, whatever the form still held', () => {
    expect(read({ type: 'market', limitPrice: '100' })).toEqual({ order: MARKET });
    expect(read({ type: 'market', limitPrice: undefined })).toEqual({ order: MARKET });
  });

  it.each(['RY.TO', 'BTC-USD', '^GSPC', '', undefined, 42, ['AAPL']])('refuses the ticker %j', (symbol) => {
    expect(read({ symbol })).toEqual({ problem: 'Enter a US stock or fund, such as AAPL or BRK-B.' });
  });

  it.each(['short', 'BUY', undefined, ['buy']])('refuses the side %j', (side) => {
    expect(read({ side })).toEqual({ problem: 'Choose buy or sell.' });
  });

  it.each(['stop', undefined, ['limit']])('refuses the type %j', (type) => {
    expect(read({ type })).toEqual({ problem: 'Choose a limit order or a market order.' });
  });

  it.each([
    0, '0', -1, '-1', '1e3', '0x10', 1e10, '10000000000', 1e21, '', ' ', 'ten', '1,000', null, undefined, true, [5], NaN, '0.0000000001', '1.2345678912',
  ])('refuses the quantity %j', (quantity) => {
    expect(read({ quantity })).toEqual({ problem: 'Enter a number of shares above zero and up to 1,000,000,000, with at most 9 decimals.' });
  });

  it('reads a whole number in each of its spellings', () => {
    expect([1, '1', ' 1 ', '1.0', '01', 1_000_000_000].map((quantity) => read({ quantity }).order.quantity)).toEqual([1, 1, 1, 1, 1, 1_000_000_000]);
  });

  it('reads parts of a share with nine decimals', () => {
    expect(['1.5', 0.1, '.5', '0.000000001', '1.234567891'].map((quantity) => read({ quantity }).order.quantity))
      .toEqual([1.5, 0.1, 0.5, 1e-9, 1.234567891]);
  });

  it.each([
    0, '0', -5, '', undefined, null, '1e2', 'ten', 1e10, [5], { valueOf: 1, toString: 1 }, 100.123, '1.0001', '190.1234', '0.99995', 0.00001,
  ])('refuses the limit price %j', (limitPrice) => {
    expect(read({ limitPrice })).toEqual({ problem: 'Enter a limit price above zero, with at most 2 decimals, or 4 below $1.' });
  });

  it('reads a limit price in cents from $1 on, and in hundredths of a cent below it', () => {
    expect(['1', '1.01', 190.12, '190.1200', '0.9999', '.0001', 0.5].map((limitPrice) => read({ limitPrice }).order.limitPrice))
      .toEqual([1, 1.01, 190.12, 190.12, 0.9999, 0.0001, 0.5]);
  });

  it.each(['quantity', 'limitPrice'])('refuses a %s of 90,000 characters at once, because the server does nothing else meanwhile', (field) => {
    const started = performance.now();
    expect(read({ [field]: `${'1'.repeat(90_000)}x` })).toEqual({ problem: expect.any(String) });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each([undefined, null, 'AAPL', []])('does not fail on %j instead of an order', (body) => {
    expect(readOrder(body)).toEqual({ problem: expect.any(String) });
  });
});

describe('checkShares', () => {
  it('takes parts of a share on a practice account only', () => {
    expect(checkShares({ quantity: 1.5 }, true)).toBeNull();
    expect(checkShares({ quantity: 1.5 }, false)).toBe('Enter a whole number of shares. Only practice accounts take parts of a share.');
    expect(checkShares({ quantity: 2 }, false)).toBeNull();
  });
});

describe('checkInstrument', () => {
  const instrument = { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', currency: 'USD' };

  it('takes the instrument that was asked for, in US dollars', () => {
    expect(checkInstrument(LIMIT, instrument)).toBeNull();
  });

  it('refuses another one, another currency and none at all', () => {
    const other = 'The broker answered with something other than AAPL, so this order cannot be sent.';
    expect(checkInstrument(LIMIT, { ...instrument, symbol: 'AAPL.TO' })).toBe(other);
    expect(checkInstrument(LIMIT, undefined)).toBe(other);
    for (const currency of ['CAD', 'usd', null, undefined]) {
      expect(checkInstrument(LIMIT, { ...instrument, currency })).toBe('AAPL is not priced in US dollars at this broker. Only US stocks and funds in US dollars can be ordered here.');
    }
  });
});

describe('checkLimitPrice', () => {
  const check = (side, limitPrice, price) => checkLimitPrice({ ...LIMIT, side, limitPrice }, price);

  it('allows a limit up to 10% worse than the market', () => {
    expect(check('buy', 110, 100)).toBeNull();
    expect(check('sell', 90, 100)).toBeNull();
    // Exactly 10%, where the binary fractions come out a hair too large.
    for (let cents = 1; cents <= 2000; cents += 1) {
      expect(check('buy', (cents * 11) / 100, cents / 10)).toBeNull();
      expect(check('sell', (cents * 9) / 100, cents / 10)).toBeNull();
    }
  });

  it('refuses one that is worse than that', () => {
    expect(check('buy', 110.1, 100)).toBe('Your limit of $110.10 is more than 10% above the last price of $100.00.');
    expect(check('buy', 110.01, 100)).not.toBeNull();
    expect(check('sell', 89.9, 100)).toBe('Your limit of $89.90 is more than 10% below the last price of $100.00.');
    expect(check('sell', 0.0089, 0.01)).toBe('Your limit of $0.0089 is more than 10% below the last price of $0.01.');
  });

  it('has nothing against a better price, or a market order', () => {
    expect(check('buy', 1, 100)).toBeNull();
    expect(check('sell', 1000, 100)).toBeNull();
    expect(checkLimitPrice(MARKET, 100)).toBeNull();
  });
});

describe('the value of an order and the limits', () => {
  const limits = { perOrder: 1000, perDay: 3000 };

  it('comes from the limit of a limit order and from the price of a market order', () => {
    expect(orderValue({ ...LIMIT, quantity: 3, limitPrice: 190.5 }, 200)).toBe(571.5);
    expect(orderValue({ ...MARKET, quantity: 3 }, 200)).toBe(600);
  });

  it('is what a sale may bring in: the limit or the price, whichever is higher', () => {
    const sale = { ...LIMIT, side: 'sell', quantity: 111, limitPrice: 9 };
    expect(orderValue(sale, 10)).toBe(1110);
    expect(orderValue({ ...sale, limitPrice: 11 }, 10)).toBe(1221);
    expect(orderValue({ ...MARKET, side: 'sell', quantity: 3 }, 200)).toBe(600);
    expect(orderValue({ ...LIMIT, quantity: 111, limitPrice: 9 }, 10)).toBe(999); // a purchase never costs more than its limit
  });

  it('may be as high as the limits', () => {
    expect(checkLimits({ value: 1000, spent: 2000, limits })).toBeNull();
    expect(checkLimits({ value: 0.1 + 0.2, spent: 0, limits: { perOrder: 0.3, perDay: 0.3 } })).toBeNull();
  });

  it('may not be a cent higher', () => {
    expect(checkLimits({ value: 1000.01, spent: 0, limits })).toBe('This order is worth $1,000.01. One real order can be at most $1,000.00 on this site.');
    expect(checkLimits({ value: 1000, spent: 2000.01, limits })).toBe('With this order, your real orders of the last 24 hours would be worth $3,000.01. They can be at most $3,000.00 on this site.');
  });

  it('is refused when it is not a number', () => {
    expect(checkLimits({ value: NaN, spent: 0, limits })).not.toBeNull();
    expect(checkLimits({ value: 1, spent: NaN, limits })).not.toBeNull();
  });
});

describe('an order that would borrow', () => {
  it('is a sale of more than the account holds', () => {
    const sale = { ...LIMIT, side: 'sell' };
    expect([2, 3, 2.5].map((held) => checkHeld(sale, held))).toEqual([null, null, null]);
    expect(checkHeld({ ...sale, quantity: 0.8 }, 0.1 + 0.7)).toBeNull(); // which is a hair less in binary fractions
    for (const held of [1.999, 0, -5]) expect(checkHeld(sale, held)).toBe('This order sells more AAPL than this account holds. This site sells no borrowed shares.');
    expect(checkHeld(sale, null)).toBe('The broker did not say how much AAPL this account holds, so this order cannot be sent.');
  });

  it('is a purchase that costs more than the cash, at its limit', () => {
    const noMoney = (cash) => `This order costs more than this account has in cash, which is ${cash}. This site sends no orders with borrowed money.`;
    expect(checkCash(LIMIT, 105, 200)).toBeNull();
    expect(checkCash(LIMIT, 95, 199.99)).toBe(noMoney('$199.99'));
    expect(checkCash(LIMIT, 105, -50)).toBe(noMoney('-$50.00'));
    expect(checkCash(LIMIT, 105, null)).toBe('The broker did not say how much cash this account has, so this order cannot be sent.');
  });

  it('is a market purchase that would cost more than the cash at 2% above the last price', () => {
    expect(checkCash(MARKET, 105, 214.2)).toBeNull(); // 2 shares at 107.10
    for (const cash of [214.19, 210]) {
      expect(checkCash(MARKET, 105, cash)).toBe(
        `This order may cost more than this account has in cash, which is $${cash.toFixed(2)}. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.`);
    }
    expect(checkCash(MARKET, 105, 315.2, { waiting: 100, fees: 1 })).toBeNull();
    expect(checkCash(MARKET, 105, 315.19, { waiting: 100, fees: 1 })).toBe(
      'This order with its fee may cost more than this account has in cash, which is $215.19 after the purchases that are still open. A market order can cost more than the last price, so this site counts 2% more for it. This site sends no orders with borrowed money.');
    expect(orderValue(MARKET, 105)).toBe(210); // what the limits count
  });

  it('is a sale of shares that a sale still open may take', () => {
    const sale = { ...LIMIT, side: 'sell' };
    expect([10, 2].map((left) => checkHeld(sale, 10, left))).toEqual([null, null]);
    for (const left of [1.999, 0, -4]) {
      expect(checkHeld(sale, 10, left)).toBe('This order sells more AAPL than this account holds after the sales that are still open. This site sells no borrowed shares.');
    }
    expect(checkHeld(sale, 10, null)).toBe('The broker did not say how much AAPL this account holds, so this order cannot be sent.');
  });

  it('is a purchase that costs more than the cash after its fee and the purchases still open', () => {
    expect(checkCash(LIMIT, 105, 300, { waiting: 100 })).toBeNull();
    expect(checkCash(LIMIT, 105, 0.1 + 0.7 + 200, { waiting: 0.8 })).toBeNull(); // which leaves a hair less than 200 in binary fractions
    expect(checkCash(LIMIT, 105, 299.99, { waiting: 100 })).toBe(
      'This order costs more than this account has in cash, which is $199.99 after the purchases that are still open. This site sends no orders with borrowed money.');
    expect(checkCash(LIMIT, 105, 201, { fees: 1 })).toBeNull();
    expect(checkCash(LIMIT, 105, 200.99, { fees: 1 })).toBe(
      'This order with its fee costs more than this account has in cash, which is $200.99. This site sends no orders with borrowed money.');
    expect(checkCash(LIMIT, 105, null, { waiting: 100, fees: 1 })).toBe('The broker did not say how much cash this account has, so this order cannot be sent.');
  });
});

describe('priceMoved', () => {
  it.each([[100, 101, false], [100, 99, false], [33, 33.33, false], [100, 101.1, true], [100, 98.9, true], [100, 100, false]])(
    'from %d to %d: %j', (before, now, moved) => expect(priceMoved(before, now)).toBe(moved),
  );
  it.each([null, undefined, 0, NaN])('counts a price of %j as moved', (now) => expect(priceMoved(100, now)).toBe(true));
});
