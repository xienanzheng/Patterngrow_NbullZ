import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrokerError } from '../brokers/errors.js';
import ibkr from '../brokers/ibkr.js';
import moomoo from '../brokers/moomoo.js';
import { changeDashboardUrl, readSignIn } from '../../frontend/src/utils/dashboardState.js';
import { oneAtATime } from '../../frontend/src/utils/oneRequest.js';
import {
  accountLabel, cancelProblem, chooseAccount, declineOrder, earlierOrders, EMPTY_FORM, followOrder, formAfter, latestOf, missingOrders, moneyWords,
  orderWords, outcomeOf, readOrder, sendOrder, signInText, statusWords, termsWords, timeLeft, whyBlocked,
} from '../../frontend/src/utils/trading.js';

const NOT_KNOWN = "Your broker did not confirm this order. It may have been placed. Look in your broker's app before you order again.";

describe('the order form', () => {
  const form = { symbol: 'AAPL', side: 'buy', quantity: '10', type: 'limit', limitPrice: '190.5' };

  it('gives the order as it will be sent', () => {
    expect(readOrder(form)).toEqual({ order: { symbol: 'AAPL', side: 'buy', quantity: 10, type: 'limit', limitPrice: 190.5 } });
    expect(readOrder({ ...form, symbol: ' brk.b ', side: 'sell', quantity: ' 3 ', limitPrice: ' .1234 ' }))
      .toEqual({ order: { symbol: 'BRK-B', side: 'sell', quantity: 3, type: 'limit', limitPrice: 0.1234 } });
  });

  it('sends no price with a market order, also when one was typed before', () => {
    expect(readOrder({ ...form, type: 'market' })).toEqual({ order: { symbol: 'AAPL', side: 'buy', quantity: 10, type: 'market', limitPrice: null } });
  });

  it.each([
    [{ symbol: '  ' }, 'Enter a ticker.'],
    [{ symbol: 'RY.TO' }, 'Enter a US stock or fund, such as AAPL or BRK-B.'],
    [{ symbol: 'BTC-USD' }, 'Enter a US stock or fund, such as AAPL or BRK-B.'],
    [{ symbol: '^GSPC' }, 'Enter a US stock or fund, such as AAPL or BRK-B.'],
    [{ symbol: 'APPLE INC' }, 'Enter a US stock or fund, such as AAPL or BRK-B.'],
    [{ side: '' }, 'Choose Buy or Sell.'],
    ...['', '0', '-3', '1.5', '1e3', '1,000', 'ten', '1000000000'].map((quantity) => [{ quantity }, 'Enter a whole number of shares, in digits only.']),
    ...['', '0', '-3', '1e3', '190,50', '$190', '190.123', '0.12345', '1000000000'].map((limitPrice) => (
      [{ limitPrice }, 'Enter a limit price in digits, with a point and at most 2 decimals, or 4 below $1.'])),
  ])('says what is wrong with %o', (change, problem) => {
    expect(readOrder({ ...form, ...change })).toEqual({ problem });
  });
});

describe('the form after an order was confirmed', () => {
  const kept = { symbol: 'AAPL', side: 'buy', quantity: '10', type: 'limit', limitPrice: '190.5' };

  it('gets back what was in it only after a clear no', () => {
    expect(formAfter('refused', kept, EMPTY_FORM)).toBe(kept);
    for (const status of ['sent', 'waiting', 'drafted', 'question', 'unknown']) expect(formAfter(status, kept, EMPTY_FORM)).toBe(EMPTY_FORM);
  });

  it('keeps what the reader typed in the meantime', () => {
    const next = { ...EMPTY_FORM, symbol: 'MSFT' };
    for (const status of ['refused', 'sent', 'unknown']) expect(formAfter(status, kept, next)).toBe(next);
  });
});

describe('one request at a time', () => {
  const held = () => {
    const calls = [];
    return { calls, request: vi.fn(() => new Promise((resolve, reject) => { calls.push({ resolve, reject }); })) };
  };

  it('does nothing at a second press while the first is out', async () => {
    const [busy, first, second] = [vi.fn(), held(), vi.fn()];
    const run = oneAtATime(busy);
    const press = run(first.request);
    await run(second);
    expect(second).not.toHaveBeenCalled();
    expect(busy.mock.calls).toEqual([[true]]);
    first.calls[0].resolve();
    await press;
    expect(first.request).toHaveBeenCalledTimes(1);
    expect(busy.mock.calls).toEqual([[true], [false]]);
  });

  it('opens again after success', async () => {
    const [run, request] = [oneAtATime(vi.fn()), vi.fn(async () => {})];
    await run(request);
    await run(request);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('opens again after failure', async () => {
    const busy = vi.fn();
    const [run, next] = [oneAtATime(busy), vi.fn(async () => {})];
    await expect(run(async () => { throw new Error('No.'); })).rejects.toThrow('No.');
    expect(busy.mock.calls).toEqual([[true], [false]]);
    await run(next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('the words for an order', () => {
  it('are short enough for a button', () => {
    expect(orderWords({ side: 'buy', quantity: 10, symbol: 'AAPL' })).toBe('Buy 10 AAPL');
    expect(orderWords({ side: 'sell', quantity: 12500, symbol: 'BRK-B' })).toBe('Sell 12,500 BRK-B');
  });

  it('do not guess what the broker left out', () => {
    expect(orderWords({ side: null, quantity: null, symbol: null })).toBe('Order for -- of something this site cannot name');
  });

  it('give the price, and the kind of an order made elsewhere', () => {
    expect(termsWords({ type: 'limit', limitPrice: 190 }, 'USD')).toBe('limit $190.00');
    expect(termsWords({ type: 'market', limitPrice: null }, 'USD')).toBe('market');
    expect(termsWords({ type: 'stop_limit', limitPrice: 190 })).toBe('stop limit 190.00');
    expect(termsWords({ type: null, limitPrice: null })).toBe('');
  });

  it('say which money it is, and take practice for granted only when the broker says so', () => {
    expect(moneyWords(true)).toBe('Practice money');
    expect(moneyWords(false)).toBe('Real money');
    expect(moneyWords(null)).toBe('Real money');
  });
});

describe('the status of an order at the broker', () => {
  it.each([
    ['open', 'Open'],
    ['partly filled', 'Partly filled'],
    ['filled', 'Filled'],
    ['cancelled', 'Cancelled'],
    ['rejected', 'Rejected by the broker'],
    ['expired', 'Expired'],
    ['waiting for you', 'Waiting for you at the broker'],
    ['other', "See your broker's app"],
    ['something new', "See your broker's app"],
  ])('%s is in words', (status, words) => {
    expect(statusWords({ status, quantity: 10, filledQuantity: 0, averagePrice: null })).toBe(words);
  });

  it('says how much was filled, also of an order that has ended', () => {
    expect(statusWords({ status: 'filled', quantity: 10, filledQuantity: 10, averagePrice: 190.1 })).toBe('Filled at 190.10');
    expect(statusWords({ status: 'filled', quantity: 10, filledQuantity: null, averagePrice: null })).toBe('Filled');
    expect(statusWords({ status: 'partly filled', quantity: 10, filledQuantity: 3, averagePrice: 190.1 })).toBe('Partly filled, 3 of 10 at 190.10');
    expect(statusWords({ status: 'cancelled', quantity: 10, filledQuantity: 3, averagePrice: null })).toBe('Cancelled, after 3 of 10 were filled');
  });
});

describe('what happened to an order', () => {
  const order = { symbol: 'AAPL', side: 'buy', quantity: 10, type: 'limit', limitPrice: 190, message: null };
  const outcome = (change, broker = 'moomoo') => outcomeOf({ ...order, ...change }, broker);

  it('while it is on its way', () => {
    expect(outcome({ status: 'sending' })).toEqual({
      title: 'Sending: Buy 10 AAPL, limit $190.00',
      lines: ['Please wait, and do not order again. This page says here how it ended.'],
    });
  });

  it('sent', () => {
    expect(outcome({ status: 'sent' })).toEqual({
      title: 'Sent: Buy 10 AAPL, limit $190.00',
      lines: ['moomoo has the order. Look under Orders on this page to see when it is filled.'],
    });
  });

  it('sent, with a word of warning first', () => {
    expect(outcome({ status: 'sent', message: 'Check this order now.' }).lines[0]).toBe('Check this order now.');
  });

  it('waiting for the reader at the broker', () => {
    expect(outcome({ status: 'waiting', message: 'Confirm the risk.' })).toEqual({
      title: 'Waiting for you: Buy 10 AAPL, limit $190.00',
      lines: ['Confirm the risk.', 'This order is not finished. Approve or decline it in your broker\'s app.'],
    });
  });

  it('saved as a draft: where to find it, and for how long', () => {
    expect(outcome({ status: 'drafted' }, 'Interactive Brokers')).toEqual({
      title: 'Saved as a draft: Buy 10 AAPL, limit $190.00',
      lines: ['Nothing is ordered yet. Find the draft at Interactive Brokers under Orders & Trades, AI Instructions. Check it and submit it there. It ends after 7 days.'],
    });
  });

  it('saved as a draft, when the server has already said where', () => {
    const message = 'Find it at Interactive Brokers under Orders & Trades, AI Instructions.';
    expect(outcome({ status: 'drafted', message }, 'Interactive Brokers').lines)
      .toEqual([message, 'Nothing is ordered yet. Check it and submit it there. It ends after 7 days.']);
  });

  it('a question of the broker', () => {
    expect(outcome({ status: 'question', message: 'This price is far from the market. Go on?' })).toEqual({
      title: 'moomoo has a question: Buy 10 AAPL, limit $190.00',
      lines: ['This price is far from the market. Go on?', 'Nothing has been sent yet.'],
    });
  });

  it('not placed, with the reason', () => {
    expect(outcome({ status: 'refused', message: 'Not enough cash.' })).toEqual({ title: 'Not placed: Buy 10 AAPL, limit $190.00', lines: ['Not enough cash.'] });
  });

  it('declined, while nobody could say whether another tab has sent it', () => {
    expect(outcome({ status: 'declined' })).toEqual({
      title: 'Not sent from this page: Buy 10 AAPL, limit $190.00',
      lines: ["You chose not to send it here. Whether it was sent from another tab could not be checked, so look in your broker's app before you order again."],
    });
  });

  it('not known: one sentence, whether the server or this page says so', () => {
    for (const message of [null, new BrokerError('UNKNOWN_OUTCOME').message]) {
      expect(outcome({ status: 'unknown', message })).toEqual({ title: 'Not known: Buy 10 AAPL, limit $190.00', lines: [NOT_KNOWN] });
    }
  });

  it('not known, with what the broker needs the reader to do', () => {
    const message = 'Reject this draft at Interactive Brokers, under Orders & Trades, AI Instructions.';
    expect(outcome({ status: 'unknown', message }).lines).toEqual([NOT_KNOWN, message]);
  });

  it('not known, when a newer server gives a status that this page has no words for', () => {
    expect(outcome({ status: 'something new' })).toEqual({ title: 'Not known: Buy 10 AAPL, limit $190.00', lines: [NOT_KNOWN] });
  });

  it('a market order has no price', () => {
    expect(outcome({ status: 'sent', type: 'market', limitPrice: null }).title).toBe('Sent: Buy 10 AAPL, market');
  });
});

describe('sending an order', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-12-28T15:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  const preview = { id: 'one', status: 'previewed', questionId: null, message: null };
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const failed = (status, message = 'No.') => () => Promise.reject(Object.assign(new Error(message), { status }));
  const is = (status, more) => ({ ...preview, status, ...more });
  /** The outcome, and the seconds until it was known. */
  const wait = async (promise) => {
    const startedAt = Date.now();
    let end;
    promise.then((order) => { end = { order, seconds: (Date.now() - startedAt) / 1000 }; });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    return end;
  };

  it('gives the answer of the server, and asks nothing more', async () => {
    const ask = vi.fn();
    expect(await wait(sendOrder(preview, async () => is('sent'), ask))).toEqual({ order: is('sent'), seconds: 0 });
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([400, 401, 404, 410, 429])('is not placed after a clear no (%i)', async (status) => {
    const ask = vi.fn();
    expect((await wait(sendOrder(preview, failed(status, 'The preview has expired.'), ask))).order).toEqual(is('refused', { message: 'The preview has expired.' }));
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([['a lost connection', lost], ['a 500', failed(500)], ['a 502', failed(502)], ['a 504', failed(504)], ['an answer without an order', async () => undefined]])(
    'only asks how it stands after %s, and never sends again',
    async (_what, answer) => {
      const send = vi.fn(answer);
      const ask = vi.fn().mockImplementationOnce(lost).mockResolvedValueOnce(is('sending')).mockResolvedValue(is('sent'));
      expect(await wait(sendOrder(preview, send, ask))).toEqual({ order: is('sent'), seconds: 9 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledTimes(3);
    },
  );

  it('waits when another tab is sending it', async () => {
    const ask = vi.fn().mockResolvedValue(is('refused', { message: 'Not enough cash.' }));
    expect((await wait(sendOrder(preview, async () => is('sending'), ask))).order).toEqual(is('refused', { message: 'Not enough cash.' }));
  });

  it('is not known after two minutes without an answer', async () => {
    const send = vi.fn(lost);
    const { order, seconds } = await wait(sendOrder(preview, send, lost));
    expect(order).toEqual(is('unknown'));
    expect(seconds).toBe(120);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is not known when the server has only the preview, because the order may still be on its way there', async () => {
    const { order, seconds } = await wait(sendOrder(preview, lost, async () => preview));
    expect(order).toEqual(is('unknown'));
    expect(seconds).toBe(120);
  });

  it('gives a second question back, and answers it with nothing', async () => {
    const first = is('question', { questionId: 'q1', message: 'Sure?' });
    const second = is('question', { questionId: 'q2', message: 'Really?' });
    const send = vi.fn(async () => second);
    expect((await wait(sendOrder(first, send, vi.fn()))).order).toEqual(second);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not show a question again while the yes to it may be on its way', async () => {
    const question = is('question', { questionId: 'q1', message: 'Sure?' });
    const ask = vi.fn().mockResolvedValueOnce(question).mockResolvedValue(is('sent'));
    expect((await wait(sendOrder(question, lost, ask))).order).toEqual(is('sent'));
  });

  it('can be followed after the page was opened again, where a no to asking says nothing about the order', async () => {
    const ask = vi.fn().mockImplementationOnce(failed(401)).mockResolvedValue(is('sent'));
    expect(await wait(followOrder(is('sending'), ask))).toEqual({ order: is('sent'), seconds: 6 });
  });
});

describe('declining the question of a broker', () => {
  const question = { id: 'one', status: 'question', questionId: 'q1', message: 'Sure?' };

  it('says that nothing was ordered when the server still has the same question', async () => {
    expect(await declineOrder(question, async () => ({ ...question })))
      .toEqual({ ...question, status: 'refused', message: 'You chose not to send it, so nothing was ordered.' });
  });

  it.each(['sending', 'sent', 'waiting', 'refused', 'unknown'])('gives the order as the server has it when it is %s, because another tab said yes', async (status) => {
    const order = { ...question, status, questionId: null, message: null };
    expect(await declineOrder(question, async () => order)).toBe(order);
  });

  it('gives the next question, which the reader has not seen', async () => {
    const next = { ...question, questionId: 'q2', message: 'Really?' };
    expect(await declineOrder(question, async () => next)).toBe(next);
  });

  it.each([
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a 500', () => Promise.reject(Object.assign(new Error('No.'), { status: 500 }))],
    ['an answer without an order', async () => undefined],
  ])('does not say that nothing was ordered after %s', async (_what, ask) => {
    expect(await declineOrder(question, ask)).toEqual({ ...question, status: 'declined', message: null });
  });
});

describe('an outcome next to the list of the server', () => {
  const is = (status, questionId = null) => ({ id: 'one', status, questionId });
  const shown = (outcome, listed) => latestOf(outcome, [{ id: 'other', status: 'sent', questionId: null }, listed]);

  it('gives way when the list knows how a lost order ended', () => {
    for (const listed of [is('sent'), is('refused'), is('drafted'), is('question', 'q1')]) expect(shown(is('unknown'), listed)).toBe(listed);
  });

  it('gives way when another tab has sent what was refused or declined here', () => {
    for (const status of ['refused', 'declined']) expect(shown(is(status, 'q1'), is('sent', 'q1'))).toEqual(is('sent', 'q1'));
  });

  it('stays not known while the list still has the question whose answer was lost', () => {
    expect(shown(is('unknown', 'q1'), is('question', 'q1'))).toEqual(is('unknown', 'q1'));
    expect(shown(is('unknown', 'q1'), is('question', 'q2'))).toEqual(is('question', 'q2'));
  });

  it('stays declined, although the server still has the question', () => {
    for (const status of ['refused', 'declined']) expect(shown(is(status, 'q1'), is('question', 'q1'))).toEqual(is(status, 'q1'));
  });

  it('stays while the list is older or has nothing to say', () => {
    expect(shown(is('unknown'), is('sending'))).toEqual(is('unknown'));
    expect(shown(is('sent', 'q1'), is('question', 'q1'))).toEqual(is('sent', 'q1'));
    expect(shown(is('sending', 'q1'), is('question', 'q1'))).toEqual(is('sending', 'q1'));
    expect(latestOf(is('unknown'), [])).toEqual(is('unknown'));
    expect(latestOf(is('unknown'), undefined)).toEqual(is('unknown'));
    expect(latestOf(null, [is('sent')])).toBeNull();
  });
});

describe('an order that the list has as on its way', () => {
  const at = (status, confirmedAt) => ({ id: 'one', status, questionId: null, confirmedAt });
  const early = '2026-12-28T15:00:00.000Z';
  const late = '2026-12-28T15:03:00.000Z';

  it('takes the place of an older no: another tab has confirmed it since', () => {
    for (const status of ['refused', 'declined']) {
      expect(latestOf(at(status, early), [at('sending', late)])).toEqual(at('sending', late));
      expect(latestOf(at(status, null), [at('sending', late)])).toEqual(at('sending', late)); // a preview that was never confirmed here
    }
  });

  it('is from before the outcome when it was not confirmed again', () => {
    for (const status of ['refused', 'declined']) expect(latestOf(at(status, late), [at('sending', late)])).toEqual(at(status, late));
  });

  it('takes the place of an order that is not known when it was confirmed again since', () => {
    const [unknown, sending] = [at('unknown', '2026-12-28T15:00:00.000Z'), at('sending', '2026-12-28T15:05:00.000Z')];
    expect(latestOf(unknown, [sending])).toBe(sending);
    expect(latestOf(at('unknown', sending.confirmedAt), [sending])).toEqual(at('unknown', sending.confirmedAt));
  });

  it('says nothing new about one whose answer was lost, because that is the same yes', () => {
    expect(latestOf(at('unknown', null), [at('sending', late)])).toEqual(at('unknown', null));
  });
});

describe('the orders before the last one', () => {
  const is = (id, status, more) => ({ id, status, questionId: null, ...more });

  it('leave out the one that is shown above them', () => {
    const orders = [is('two', 'sent'), is('one', 'filled')];
    expect(earlierOrders(orders, is('two', 'unknown'), [])).toEqual([is('one', 'filled')]);
    expect(earlierOrders(orders, null, [])).toEqual(orders);
    expect(earlierOrders(undefined, null, [])).toEqual([]);
  });

  it('show a question that was declined here as declined, although the server still has it', () => {
    const question = is('one', 'question', { questionId: 'q1', message: 'Sure?' });
    for (const status of ['refused', 'declined']) {
      const declined = { ...question, status, message: null };
      expect(earlierOrders([is('two', 'sent'), question], is('two', 'sent'), [declined])).toEqual([declined]);
    }
  });

  it('show what became of it when the server knows more', () => {
    const declined = is('one', 'declined', { questionId: 'q1' });
    expect(earlierOrders([is('one', 'sent')], null, [declined])).toEqual([is('one', 'sent')]);
  });
});

describe('cancelling an order', () => {
  const order = { side: 'buy', quantity: 2, symbol: 'MSFT' };
  const NOT_KNOWN_CANCEL = 'It is not known whether "Buy 2 MSFT" was cancelled. Look at the list below or in your broker\'s app.';

  it.each([400, 401, 404, 409, 422, 429])('has not worked after a clear no (%i), and the reason is said', (status) => {
    expect(cancelProblem(order, Object.assign(new Error('The broker refused this.'), { status }))).toBe('"Buy 2 MSFT" was not cancelled. The broker refused this.');
  });

  it('is not known after a lost connection or a failure of the server', () => {
    expect(cancelProblem(order, new TypeError('Failed to fetch'))).toBe(NOT_KNOWN_CANCEL);
    for (const status of [500, 502, 504]) expect(cancelProblem(order, Object.assign(new Error('No.'), { status }))).toBe(NOT_KNOWN_CANCEL);
  });
});

describe('the list of orders confirmed on this site', () => {
  it('is said to be missing when it could not be loaded, because an order may be on its way', () => {
    expect(missingOrders({ ready: true }, 'Server error.'))
      .toBe("The orders confirmed on this site could not be loaded, so one that is on its way may be missing here. Look in your broker's app before you order again.");
  });

  it('is not mentioned when it has loaded, or when connections are not set up', () => {
    expect(missingOrders({ ready: true }, null)).toBeNull();
    expect(missingOrders({ ready: false }, 'Broker connections are not set up on this site yet.')).toBeNull();
    expect(missingOrders(null, 'Server error.')).toBeNull();
  });
});

describe('the time left to confirm', () => {
  const now = Date.parse('2026-12-28T15:00:00Z');
  it.each([
    ['2026-12-28T15:05:00Z', '5:00'],
    ['2026-12-28T15:01:09.900Z', '1:09'],
    ['2026-12-28T15:00:01Z', '0:01'],
    ['2026-12-28T15:00:00.900Z', null],
    ['2026-12-28T14:59:00Z', null],
    [null, null],
  ])('until %s is %s, when the server sent only a time', (expiresAt, left) => {
    expect(timeLeft({ expiresAt, arrivedAt: now }, now)).toBe(left);
  });

  it('counts from when the answer arrived, so a wrong clock changes nothing', () => {
    // By this clock the preview was over long before it arrived.
    const order = { secondsLeft: 299, expiresAt: '2026-12-28T14:00:00Z', arrivedAt: now };
    expect(timeLeft(order, now)).toBe('4:59');
    expect(timeLeft(order, now + 61_500)).toBe('3:57');
    expect(timeLeft(order, now + 298_000)).toBe('0:01');
    expect(timeLeft(order, now + 299_000)).toBeNull();
  });

  it('is over at once when the server says that no second is left', () => {
    expect(timeLeft({ secondsLeft: 0, expiresAt: '2026-12-28T16:00:00Z', arrivedAt: now }, now)).toBeNull();
  });

  it('takes the time of the server when the seconds are null', () => {
    expect(timeLeft({ secondsLeft: null, expiresAt: '2026-12-28T15:05:00Z', arrivedAt: now }, now)).toBe('5:00');
  });
});

describe('accounts', () => {
  const paper = { broker: 'alpaca', id: 'a', name: 'Practice account', institution: 'Alpaca', lastDigits: '1234', isPaper: true, canTrade: true, reason: null };
  const real = { broker: 'moomoo', id: 'b', name: 'moomoo account', institution: 'moomoo', lastDigits: null, isPaper: false, canTrade: true, reason: null };

  it('are named with their brokerage once, and the last digits', () => {
    expect(accountLabel(paper)).toBe('Alpaca, Practice account, ending in 1234');
    expect(accountLabel(real)).toBe('moomoo account');
    expect(accountLabel({ name: null, institution: null, lastDigits: null })).toBe('Account without a name');
  });

  it('are chosen by the reader, unless there is only one', () => {
    const complete = { accounts: [paper, real], problems: [] };
    expect(chooseAccount(complete, null)).toBeNull();
    expect(chooseAccount(complete, { broker: 'moomoo', id: 'b' })).toBe(real);
    expect(chooseAccount({ accounts: [paper], problems: [] }, null)).toBe(paper);
    expect(chooseAccount(null, null)).toBeNull();
  });

  it('never change by themselves from the chosen one to the only one that could be loaded', () => {
    expect(chooseAccount({ accounts: [real], problems: [] }, { broker: 'alpaca', id: 'a' })).toBeNull();
    expect(chooseAccount({ accounts: [real], problems: [{ broker: 'alpaca', code: 'UNREACHABLE', message: 'No.' }] }, null)).toBeNull();
  });

  it('say why they take no orders', () => {
    expect(whyBlocked(paper, false)).toBeNull();
    expect(whyBlocked(real, true)).toBeNull();
    expect(whyBlocked(real, false)).toBe('Real orders are switched off on this site.');
    expect(whyBlocked({ ...real, canTrade: false, reason: 'This account is closed.' }, false)).toBe('This account is closed.');
  });

  it('do not say that real orders are switched off when nobody knows', () => {
    expect(whyBlocked(real, undefined)).toBe('The settings of this site have not loaded, so it is not known whether real orders are switched on.');
    expect(whyBlocked(paper, undefined)).toBeNull();
  });
});

describe('the way back from signing in at a broker', () => {
  const setup = (connections = []) => ({
    connections,
    brokers: [
      { id: 'moomoo', name: 'moomoo', beforeSignIn: moomoo.beforeSignIn },
      { id: 'ibkr', name: 'Interactive Brokers', beforeSignIn: ibkr.beforeSignIn, signInProblems: ibkr.signInProblems },
    ],
  });

  it('is read once: the address of the page does not keep it', () => {
    const search = '?tab=trading&broker=moomoo&signin=ok';
    expect(readSignIn(search)).toEqual({ broker: 'moomoo', result: 'ok' });
    expect(changeDashboardUrl(search, {})).toBe('/dashboard?tab=trading');
    expect(readSignIn('?tab=trading')).toBeNull();
    expect(readSignIn('?tab=trading&broker=moomoo')).toBeNull();
    expect(readSignIn('?signin=failed')).toEqual({ broker: null, result: 'failed' });
  });

  it('says that the broker is connected only when it is', () => {
    const signIn = { broker: 'moomoo', result: 'ok' };
    expect(signInText(signIn, setup([{ broker: 'moomoo', needsSignIn: false }]))).toBe('moomoo is connected.');
    for (const connections of [[], [{ broker: 'moomoo', needsSignIn: true }], [{ broker: 'ibkr', needsSignIn: false }]]) {
      expect(signInText(signIn, setup(connections))).toBe(`Signing in at moomoo did not work, so nothing has changed here. ${moomoo.beforeSignIn}`);
    }
  });

  it('says what went wrong, and what to look at the next time', () => {
    expect(signInText({ broker: 'moomoo', result: 'cancelled' }, setup())).toBe('You stopped signing in at moomoo, so nothing has changed here.');
    expect(signInText({ broker: 'moomoo', result: 'failed' }, setup())).toBe(`Signing in at moomoo did not work, so nothing has changed here. ${moomoo.beforeSignIn}`);
    expect(signInText({ broker: 'ibkr', result: 'mode' }, setup())).toBe(ibkr.signInProblems.mode);
    expect(signInText({ broker: null, result: 'failed' }, setup())).toBe('Signing in at your broker did not work, so nothing has changed here.');
  });

  it('never repeats what somebody wrote into the address', () => {
    for (const [broker, result] of [['<b>x</b>', 'Call this number'], ['ibkr', 'constructor'], ['constructor', 'mode']]) {
      expect(signInText({ broker, result }, setup())).toMatch(/^Signing in at (your broker|Interactive Brokers) did not work, so nothing has changed here\./);
    }
  });
});
