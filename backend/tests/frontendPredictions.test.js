import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrediction, withdrawPrediction } from '../../frontend/src/services/api.js';
import { predictionText, recordText, standingText } from '../../frontend/src/utils/predictions.js';

const call = (change = {}) => ({
  id: 'call-1', symbol: 'AAPL', direction: 'up', horizonDays: 20, priceDate: '2026-12-24', startPrice: 190.2, targetDate: '2027-01-27',
  note: null, secondOpinion: null, status: 'open', actualPrice: null, actualDate: null, changePercent: null, ...change,
});

afterEach(() => vi.unstubAllGlobals());

describe('the record', () => {
  const summary = (graded, right, change = {}) => ({
    open: 0, withdrawn: 0, graded, right, secondOpinion: { graded: 0, right: 0 }, alwaysUp: { graded, right: graded }, ...change,
  });

  it('is the reader, TimesFM and always guessing up, each on its own count', () => {
    expect(recordText(summary(4, 3, { secondOpinion: { graded: 3, right: 1 }, alwaysUp: { graded: 4, right: 2 } })))
      .toMatchObject({ mine: '3 of 4 right', timesfm: '1 of 3 right', alwaysUp: '2 of 4 right' });
  });

  it('has a percentage from ten marked calls on, and only counts below', () => {
    expect(recordText(summary(9, 6)).mine).toBe('6 of 9 right');
    expect(recordText(summary(10, 6)).mine).toBe('6 of 10 right (60%)');
    // TimesFM had a view on nine of these twelve only.
    expect(recordText(summary(12, 8, { secondOpinion: { graded: 9, right: 5 }, alwaysUp: { graded: 12, right: 7 } })))
      .toEqual({ mine: '8 of 12 right (67%)', timesfm: '5 of 9 right', alwaysUp: '7 of 12 right (58%)', note: '' });
  });

  it('says when nothing is marked yet, which is not the same as none right', () => {
    expect(recordText(summary(0, 0))).toEqual({ mine: 'None marked yet.', timesfm: 'None marked yet.', alwaysUp: 'None marked yet.', note: '' });
    expect(recordText(summary(2, 0)).mine).toBe('0 of 2 right');
  });

  it('says how many calls were withdrawn, and that a few marked ones say little', () => {
    expect(recordText(summary(0, 0, { withdrawn: 1 })).note).toBe('1 call was withdrawn and is not counted.');
    expect(recordText(summary(10, 6, { withdrawn: 3 })).note).toBe('3 calls were withdrawn and are not counted.');
    expect(recordText(summary(9, 6)).note).toBe('Fewer than ten marked calls are too few to judge by.');
    expect(recordText(summary(1, 1, { withdrawn: 2 })).note)
      .toBe('Fewer than ten marked calls are too few to judge by. 2 calls were withdrawn and are not counted.');
  });
});

describe('one call', () => {
  it('has its direction, its length, the start price and the due date', () => {
    expect(predictionText(call({ currency: 'USD' }))).toBe('Up over 1 month from $190.20, due Jan 27, 2027');
    expect(predictionText(call({ direction: 'down', horizonDays: 5, startPrice: 71.5, targetDate: '2027-01-04', currency: 'GBp' })))
      .toBe('Down over 1 week from GBp 71.50, due Jan 4, 2027');
  });

  it('has a price without a currency when that is not known, never a guessed one', () => {
    expect(predictionText(call({ horizonDays: 60 }))).toBe('Up over 3 months from 190.20, due Jan 27, 2027');
  });
});

describe('how a call stands', () => {
  const stock = (price, change = {}) => ({ status: 'ok', price, currency: 'USD', ...change });

  it('is the last price and its change since the call while it is open', () => {
    expect(standingText(call({ startPrice: 200 }), stock(210))).toBe('Last price $210.00, +5.00% since the call.');
    expect(standingText(call({ startPrice: 200, direction: 'down' }), stock(190))).toBe('Last price $190.00, −5.00% since the call.');
  });

  it('gives a reason instead of the price when there is none', () => {
    expect(standingText(call(), undefined)).toBe('Loading the last price…');
    expect(standingText(call(), { status: 'not_found', price: null })).toBe('This ticker has no prices any more.');
    expect(standingText(call(), { status: 'unavailable', price: null })).toBe('The last price could not be loaded.');
  });

  // The start price stays in the shares of its day: 10 for 1 is not a fall of 90%.
  it('gives no change when the stock seems to have split since the call', () => {
    for (const [startPrice, price] of [[1000, 101], [200, 99], [10, 101]]) {
      expect(standingText(call({ startPrice }), stock(price)))
        .toBe(`Last price $${price}.00. It does not fit the start price, as after a stock split, so no change is shown. The result counts splits.`);
    }
    expect(standingText(call({ startPrice: 100 }), stock(139))).toBe('Last price $139.00, +39.00% since the call.');
  });

  it('is the result once the call is marked', () => {
    expect(standingText(call({ status: 'right', changePercent: 5.204, actualDate: '2027-01-27', actualPrice: 200.1 }))).toBe('Right: +5.20% by Jan 27, 2027.');
    expect(standingText(call({ status: 'wrong', changePercent: -1.5, actualDate: '2027-01-28', actualPrice: 187.35 }))).toBe('Wrong: −1.50% by Jan 28, 2027.');
    expect(standingText(call({ status: 'unchanged', changePercent: 0, actualDate: '2027-01-27', actualPrice: 190.2 })))
      .toBe('Not counted: the price was the same on Jan 27, 2027.');
  });

  it('is said of a withdrawn call, and of one whose result is late', () => {
    expect(standingText(call({ status: 'withdrawn' }), stock(210))).toBe('Withdrawn, not counted.');
    expect(standingText(call({ status: 'waiting' }), stock(210)))
      .toBe('It is due, but the price for its result could not be loaded yet. The next visit tries again.');
  });
});

describe('the requests', () => {
  it('send what the reader chose and nothing about prices or dates', async () => {
    const fetchMock = vi.fn(async () => new Response('{"row":{}}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await createPrediction({ symbol: 'BRK-B', direction: 'down', horizonDays: 5, note: 'Too high' }, 'made-up');
    await withdrawPrediction('call-1', 'made-up');
    const [[createUrl, create], [withdrawUrl, withdraw]] = fetchMock.mock.calls;
    expect([create.method, createUrl]).toEqual(['POST', '/api/predictions']);
    expect(JSON.parse(create.body)).toEqual({ symbol: 'BRK-B', direction: 'down', horizonDays: 5, note: 'Too high' });
    expect([withdraw.method, withdrawUrl]).toEqual(['POST', '/api/predictions/call-1/withdraw']);
    for (const { headers } of [create, withdraw]) expect(headers.Authorization).toBe('Bearer made-up');
  });
});
