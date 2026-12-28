import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveOrdersOn, mayUseRealAccounts, orderLimits } from '../brokers/access.js';
import { BrokerError, cleanText, sendBrokerError } from '../brokers/errors.js';
import { isSecretBoxReady, seal, unseal } from '../brokers/secretBox.js';

const KEY = Buffer.alloc(32, 1).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 2).toString('base64');
const CONTEXT = 'user-1:alpaca';
const VALUE = { keyId: 'test-id', secretKey: 'test-välue' };

beforeEach(() => vi.stubEnv('BROKER_ENCRYPTION_KEY', KEY));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('secretBox', () => {
  const signInAgain = expect.objectContaining({ code: 'SIGN_IN_AGAIN' });
  /** The step that failed. The reader gets the same sentence for each. */
  const because = (code) => expect.objectContaining({
    code: 'SIGN_IN_AGAIN', message: 'The saved sign-in for this broker no longer works. Please connect it again.', cause: { code },
  });
  // The parts as bytes, changed and put together again.
  const rebuild = (text, change) => {
    const [version, ...parts] = text.split('.');
    return [version, ...change(...parts.map((part) => Buffer.from(part, 'base64url'))).map((part) => part.toString('base64url'))].join('.');
  };

  it('opens what it sealed, and shows none of it', () => {
    const sealed = seal(VALUE, CONTEXT);
    expect(sealed).toMatch(/^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/); // 12 bytes, 16 bytes, the data
    expect(Buffer.from(sealed.split('.')[3], 'base64url').toString()).not.toContain('test');
    expect(unseal(sealed, CONTEXT)).toEqual(VALUE);
  });

  it('seals the same value differently each time', () => {
    const [first, second] = [seal(VALUE, CONTEXT).split('.'), seal(VALUE, CONTEXT).split('.')];
    for (const part of [1, 2, 3]) expect(first[part]).not.toBe(second[part]);
  });

  it('does not open after any byte has changed', () => {
    const sealed = seal(VALUE, CONTEXT);
    const flip = (bytes, at) => Buffer.from(bytes.map((byte, i) => (i === at ? byte ^ 1 : byte)));
    let changed = 0;
    for (const part of [0, 1, 2]) {
      const { length } = Buffer.from(sealed.split('.')[part + 1], 'base64url');
      for (let at = 0; at < length; at += 1) {
        const text = rebuild(sealed, (...parts) => parts.map((bytes, i) => (i === part ? flip(bytes, at) : bytes)));
        expect(() => unseal(text, CONTEXT)).toThrow(signInAgain);
        changed += 1;
      }
    }
    expect(changed).toBe(12 + 16 + Buffer.byteLength(JSON.stringify(VALUE)));
  });

  it.each(['user-2:alpaca', 'user-1:moomoo', ''])('does not open in another place: "%s"', (context) => {
    const sealed = seal(VALUE, CONTEXT);
    expect(() => unseal(sealed, context)).toThrow(because('NOT_AUTHENTIC'));
  });

  it.each([['another key', OTHER_KEY, 'NOT_AUTHENTIC'], ['no key', '', 'NO_KEY'], ['half a key', KEY.slice(0, 22), 'NO_KEY']])(
    'does not open with %s, and says so in the cause', (_name, key, step) => {
      const sealed = seal(VALUE, CONTEXT);
      vi.stubEnv('BROKER_ENCRYPTION_KEY', key);
      expect(() => unseal(sealed, CONTEXT)).toThrow(because(step));
    },
  );

  it.each([15, 12, 4, 0])('does not accept a tag cut to %i bytes', (length) => {
    const text = rebuild(seal(VALUE, CONTEXT), (nonce, tag, data) => [nonce, tag.subarray(0, length), data]);
    expect(() => unseal(text, CONTEXT)).toThrow(signInAgain);
  });

  it('does not open another version, or what is not sealed at all', () => {
    const sealed = seal(VALUE, CONTEXT);
    for (const text of [sealed.replace('v1.', 'v2.'), sealed.slice(3), 'test-id', '', null, undefined]) {
      expect(() => unseal(text, CONTEXT)).toThrow(because('UNKNOWN_VERSION'));
    }
    expect(() => unseal('v1', CONTEXT)).toThrow(because('NOT_AUTHENTIC'));
  });

  it.each([
    ['missing', undefined], ['empty', ''], ['short', Buffer.alloc(31, 1).toString('base64')], ['long', Buffer.alloc(33, 1).toString('base64')],
    ['hex', Buffer.alloc(32, 1).toString('hex')], ['not base64', `*${KEY}`], ['32 letters', 'a'.repeat(32)],
  ])('is not ready with a key that is %s, and seals nothing', (_name, key) => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', key);
    expect(isSecretBoxReady()).toBe(false);
    expect(() => seal(VALUE, CONTEXT)).toThrow(expect.objectContaining({ code: 'NOT_SET_UP' }));
  });

  it('is ready with 32 bytes in base64', () => {
    expect(isSecretBoxReady()).toBe(true);
  });
});

describe('access to real accounts', () => {
  it('is only for the listed users', () => {
    vi.stubEnv('BROKER_OWNER_IDS', ' user-1, user-2 ,');
    expect(['user-1', 'user-2', 'user-3', 'user', '', undefined].map(mayUseRealAccounts)).toEqual([true, true, false, false, false, false]);
  });

  it.each([undefined, ''])('is for nobody when the list is %j', (list) => {
    vi.stubEnv('BROKER_OWNER_IDS', list);
    expect(['user-1', '', undefined].map(mayUseRealAccounts)).toEqual([false, false, false]);
  });

  it.each([['on', true], [undefined, false], ['', false], ['ON', false], ['on ', false], ['true', false], ['off', false]])(
    'has live orders when LIVE_ORDERS is %j: %j', (setting, on) => {
      vi.stubEnv('LIVE_ORDERS', setting);
      expect(liveOrdersOn()).toBe(on);
    },
  );

  it.each([
    [undefined, undefined, 1000, 3000], ['250', '500.5', 250, 500.5], ['', ' ', 1000, 3000], ['0', '-5', 1000, 3000],
    ['$500', '1,000', 1000, 3000], ['Infinity', 'NaN', 1000, 3000],
  ])('has the limits %j and %j as %d and %d', (order, day, perOrder, perDay) => {
    vi.stubEnv('ORDER_MAX_USD', order);
    vi.stubEnv('ORDER_DAILY_MAX_USD', day);
    expect(orderLimits()).toEqual({ perOrder, perDay });
  });
});

describe('broker errors', () => {
  const answer = (error) => {
    const res = { req: { method: 'POST', baseUrl: '/api/broker' }, status: vi.fn(() => res), json: vi.fn(() => res) };
    sendBrokerError(res, error);
    return [res.status.mock.lastCall[0], res.json.mock.lastCall[0]];
  };

  it.each([
    ['BAD_REQUEST', 400], ['NOT_FOUND', 404], ['PREVIEW_EXPIRED', 410],
    ['NOT_SET_UP', 503], ['SIGN_IN_AGAIN', 409], ['REFUSED', 422], ['NOT_TRADABLE', 422], ['UNKNOWN_OUTCOME', 502], ['UNREACHABLE', 502], ['RATE_LIMITED', 429],
  ])('answers %s with %i', (code, status) => {
    expect(answer(new BrokerError(code, 'Not enough money.'))).toEqual([status, { error: 'Not enough money.', code }]);
    // A broker may give no reason. The reader still gets a sentence.
    expect(answer(new BrokerError(code, ''))).toEqual([status, { error: expect.stringMatching(/^[A-Z][^—]+\.$/), code }]);
  });

  it('never offers to try an order again that may have been placed', () => {
    expect(new BrokerError('UNKNOWN_OUTCOME').message).toBe("The broker did not confirm this order. It may have been placed, so check the broker's own app.");
  });

  it.each([
    ['its code', Object.assign(new Error('connect test-value'), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['its name', new TypeError('fetch failed: test-value'), 'TypeError'],
    ['its name when the code is a number', new DOMException('aborted: test-value', 'TimeoutError'), 'TimeoutError'],
  ])('keeps the cause for the log, by %s and never its message', (_name, cause, logged) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(answer(new BrokerError('UNREACHABLE', 'No answer.', { cause }))[1]).toEqual({ error: 'No answer.', code: 'UNREACHABLE' });
    expect(warn.mock.calls).toEqual([['Broker error UNREACHABLE:', logged]]);
  });

  it('logs nothing about a BrokerError without a cause', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer(new BrokerError('REFUSED', 'Not enough money.'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives nothing away about any other error, even one with a code', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(answer(Object.assign(new Error('relation missing'), { code: 'REFUSED' })))
      .toEqual([500, { error: 'Something went wrong on the server. Please try again.' }]);
  });
});

describe('cleanText', () => {
  it.each([
    ['insufficient buying power (requested: 100.00, available: 5)', 'insufficient buying power (requested: 100.00, available: 5)'],
    ['  Order\r\n\trejected.\u0000\u202e ', 'Order rejected.'],
    ['<h4>Order rejected</h4><br/>Price &lt; 5', 'Order rejected Price < 5'],
    ['Price must be &lt; 5&nbsp;USD &amp; &gt; 1. It&#39;s &quot;final&quot;', 'Price must be < 5 USD & > 1. It\'s "final"'],
    ['&amp;lt; stays as it was typed', '&lt; stays as it was typed'],
    ['quantity must be < 100 and > 5', 'quantity must be < 100 and > 5'],
    ['Sign in at https://broker.test/login?code=abc first', 'Sign in at first'],
    ['See www.broker.test/login?code=abc123 first', 'See first'],
    ['Go to app.broker.markets/brokerage/dashboard to fix it', 'Go to to fix it'],
    ['Go to app.broker.markets to fix it', 'Go to to fix it'],
    ['Sent back to localhost.test:8080/callback just now', 'Sent back to just now'],
    ['See broker.test?id=5 first', 'See first'],
    ['See broker.test:8443 first', 'See first'],
    ['See broker.test#orders first', 'See first'],
    ['See broker.test/ORDERS first', 'See first'],
    ['See BROKER.TEST/ORDERS first', 'See first'],
    ['See APP.BROKER.TEST/ORDERS?ID=5 first', 'See first'],
    ['Link&nbsp;https://broker.test/a?b=1&amp;c=2&nbsp;is old', 'Link is old'],
    ['Failed with code=abc and access_token=x.y-z, api_key="k1" too', 'Failed with and too'],
    ['token kJhGfDsAqWeRtYuIoPzXcVbNmLkJhGfD is old', 'token is old'],
    ['token qwertyuiopasdfghjklzxcvbnmqwerty is old', 'token is old'],
    ['order 0a1b2c3d-0000-4000-8000-000000000001 was refused', 'order was refused'],
    ['key PKTEST00000000000000 is not active', 'key is not active'],
    ['pattern_day_trader_restriction applies', 'pattern_day_trader_restriction applies'],
    ['asset not found for BRK.B', 'asset not found for BRK.B'],
    ['Amazon.com, Inc. Common Stock', 'Amazon.com, Inc. Common Stock'], // the names of companies come this way too
    ['Is this Amazon.com? Or Amazon.com: 5 shares', 'Is this Amazon.com? Or Amazon.com: 5 shares'],
    ['The limit is too high.Continue?Yes.Code:403', 'The limit is too high.Continue?Yes.Code:403'],
    ['Trip.com Group Limited American Depositary Shares', 'Trip.com Group Limited American Depositary Shares'],
    ['J.P. Morgan &amp; Co./DE', 'J.P. Morgan & Co./DE'],
    ['Buy/sell of 1.5/2 shares at $5.25 refused.Try again.', 'Buy/sell of 1.5/2 shares at $5.25 refused.Try again.'],
    ['Error code 4031: the key is not active', 'Error code 4031: the key is not active'],
    ['See Broker.Com/login?sid=abc123', 'See'],
    ['See 10.0.0.1:8080/cb?sid=1', 'See'],
    ['See localhost:8080/cb?sid=1', 'See'],
    ['See 10.0.0.1:8080 or localhost:8080 first', 'See or first'],
    ['See broker.test:443/login first', 'See first'],
    ['Sent to user:secret@broker.com/x just now', 'Sent to just now'],
    ['user:secret@broker.com/x', ''],
    ['US.AAPL:150.25 is outside the band', 'US.AAPL:150.25 is outside the band'], // moomoo writes a stock with its market
    ['Switch from US.AAPL/US.MSFT first', 'Switch from US.AAPL/US.MSFT first'],
    ['HK.BABA/SG.DBS:1500 is outside the band', 'HK.BABA/SG.DBS:1500 is outside the band'],
    ['ORDER REJECTED.CODE:403', 'ORDER REJECTED.CODE:403'],
    ['Max.qty:100 for this order', 'Max.qty:100 for this order'],
    ['The limit is wrong.price:1500.25 is too high', 'The limit is wrong.price:1500.25 is too high'],
    ['Sold 100@5.25, ID:7, of AAPL:100@5.25 today', 'Sold 100@5.25, ID:7, of AAPL:100@5.25 today'],
  ])('turns %j into %j', (text, clean) => {
    expect(cleanText(text)).toBe(clean);
  });

  it('is at most 300 characters and never ends in half a character', () => {
    expect(cleanText('ab '.repeat(200))).toBe('ab '.repeat(100));
    const cut = cleanText(`${'- '.repeat(149)}-😀 and more`);
    expect(cut).toHaveLength(300);
    expect(cut.isWellFormed()).toBe(true);
  });

  it.each([
    'a', 'a.', 'a-', 'code', '<a', '&lt;', 'www', '1', 'aB/', 'AB.', 'a.b?', '1.', 'a:', 'a:b@', 'a@', 'a/', 'a/b?', 'a.bc:', 'a.bc:1', 'US.', 'a ',
  ])('reads 90,000 characters of "%s" at once, because the server does nothing else meanwhile', (part) => {
    const started = performance.now();
    cleanText(part.repeat(90_000 / part.length));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each([[undefined], [null], [42], [{ message: 'no' }], [['no']], ['']])('has no text for %j', (value) => {
    expect(cleanText(value)).toBe('');
  });
});
