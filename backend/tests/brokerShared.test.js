import { describe, expect, it } from 'vitest';
import { has, isText, ownPage, refuseOldPrice } from '../brokers/shared.js';

describe('what moomoo and Interactive Brokers have in common', () => {
  it.each([
    ['https://broker.test/x?a=1', 'https://broker.test/x?a=1'], ['https://www.other.test/x', 'https://www.other.test/x'], ['https://a.b.broker.test', 'https://a.b.broker.test/'],
    ['http://broker.test/x', null], ['https://mybroker.test/x', null], ['https://broker.test.evil.test/x', null], ['https://broker.test@evil.test/x', null],
    ['javascript:alert(1)', null], ['/x', null], ['', null], [undefined, null], [5, null],
  ])('opens the page %s only at the hosts of the broker', (address, page) => {
    expect(ownPage(address, ['broker.test', 'other.test'])).toBe(page);
  });

  it('refuses an old price for a market order', () => {
    expect(() => refuseOldPrice('AAPL', null)).not.toThrow();
    expect(() => refuseOldPrice('AAPL', 'Dec 28, 2026, 9:54 AM')).toThrow(expect.objectContaining({
      code: 'REFUSED', message: 'The last price for AAPL is from Dec 28, 2026, 9:54 AM in New York. That is too old for a market order. Use a limit order.',
    }));
  });

  it('knows a right by its whole name, and a text from what is none', () => {
    expect([has('trade:read quote:read', 'trade:read'), has('trade:readonly', 'trade:read'), has('', 'trade:read')]).toEqual([true, false, false]);
    expect(['a', '', null, undefined, 5, ['a']].map(isText)).toEqual([true, false, false, false, false, false]);
  });
});
