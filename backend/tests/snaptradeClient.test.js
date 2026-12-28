import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snaptradeClient } from '../brokers/snaptradeClient.js';

const API = 'https://api.snaptrade.com';
const EXAMPLE = { clientId: 'YOUR_CLIENT_ID', consumerKey: 'YOUR_CONSUMER_KEY' };
const CREDENTIALS = { clientId: 'test-client-1', consumerKey: 'test-consumer-key-0001' };
const SECRETS = /test-client|test-consumer|clientId=|timestamp=|Signature|test-body/;
const ORDER = { account_id: 'acc-1', units: 1, client_order_id: 'test-body' };

const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const timeout = () => { throw new DOMException(`aborted: ${API}/?clientId=${CREDENTIALS.clientId}`, 'TimeoutError'); };
const lost = () => { throw new TypeError(`fetch failed: ${CREDENTIALS.consumerKey}`); };
const withCode = (code, message) => expect.objectContaining(message ? { code, message } : { code });
const answer = (give) => fetch.mockImplementation(async () => give());
const read = () => snaptradeClient(CREDENTIALS).request('GET', '/accounts/all');
const place = () => snaptradeClient(CREDENTIALS).request('POST', '/trade/place', { body: ORDER, placing: true });

/** The error of `promise`, after checking that nothing of the request is in it. */
const failure = async (promise) => {
  const error = await promise.then(() => null, (thrown) => thrown);
  expect(error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  expect(`${error.message} ${JSON.stringify(error.cause)} ${error.cause?.message}`).not.toMatch(SECRETS);
  return error;
};

beforeEach(() => {
  vi.useFakeTimers({ now: 1715123456_789, toFake: ['Date'] });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ ok: true })());
  for (const method of ['log', 'info', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  for (const method of ['log', 'info', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(SECRETS);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('signing', () => {
  const query = 'clientId=YOUR_CLIENT_ID&timestamp=1715123456';

  it.each([
    ['POST', '/symbols', { substring: 'AAPL' }, 'TIrAXRIywVDtud68tti2kh1fDmzi/2aNdmhABjvabMw='],
    ['GET', '/accounts/all', undefined, 'Od3Oa3stGTbYkQ+Ex4yeuqIf/1l5v9F6pEUVy5jPRts='],
    ['POST', '/trade/place', {
      units: 1, account_id: '917c8734-8470-4a3e-a18f-57c3f2ee6631', action: 'BUY', symbol: 'AAPL', order_type: 'Limit', time_in_force: 'Day', price: 150.25,
      client_order_id: '11111111-1111-4111-8111-111111111111',
    }, 'pZjcl1GpsyeBthkMMzY1BfSRgqQftE6lpcjw0XnXKQ8='],
  ])('gives the known signature for %s %s', async (method, path, body, signature) => {
    expect(await snaptradeClient(EXAMPLE).request(method, path, { body })).toEqual({ ok: true });
    const [[url, sent]] = fetch.mock.calls;
    expect(url).toBe(`${API}${path}?${query}`);
    expect(sent).toMatchObject({ method, redirect: 'error', signal: expect.any(AbortSignal) });
    expect(sent.headers).toEqual({ Signature: signature, ...(body && { 'Content-Type': 'application/json' }) });
    expect(sent.body && JSON.parse(sent.body)).toEqual(body);
  });

  it('signs the query byte for byte as it is sent', async () => {
    const credentials = { clientId: 'A+B/C=1 é', consumerKey: 'key' };
    await snaptradeClient(credentials).request('GET', '/accounts/a-1/quotes', { query: { symbols: "x y&z='~*,1" } });
    const [[url, { headers }]] = fetch.mock.calls;
    expect(new URL(url).href).toBe(url); // so fetch changes nothing in it
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ clientId: 'A+B/C=1 é', timestamp: '1715123456', symbols: "x y&z='~*,1" });
    const signed = `{"content":null,"path":"/accounts/a-1/quotes","query":"${url.split('?')[1]}"}`;
    expect(headers.Signature).toBe(createHmac('sha256', 'key').update(signed).digest('base64'));
  });

  it('sorts the names at every level, but not a list', async () => {
    await snaptradeClient({ clientId: 'A', consumerKey: 'key' }).request('POST', '/x', { body: { b: [{ d: 2, c: 1 }, 'a'], a: { f: null, e: 0 } } });
    const signed = '{"content":{"a":{"e":0,"f":null},"b":[{"c":1,"d":2},"a"]},"path":"/x","query":"clientId=A&timestamp=1715123456"}';
    expect(fetch.mock.calls[0][1].headers.Signature).toBe(createHmac('sha256', 'key').update(signed).digest('base64'));
  });
});

describe('errors', () => {
  const NO_REASON = 'The broker refused this and gave no reason.';
  const BUSY = 'The broker is getting too many requests. Please try again shortly.';
  const AGAIN = 'The saved sign-in for this broker no longer works. Please connect it again.';
  const DISABLED = 'Unable to sync with brokerage account because the connection is disabled.';
  const USED = 'An order with this client_order_id was already submitted.';
  const UNKNOWN = "The broker did not confirm this order. It may have been placed, so check the broker's own app.";
  const AWAY = 'The broker could not be reached. Please try again.';

  // status, the answer, what reading makes of it, and what placing an order makes of it
  it.each([
    [400, { default_detail: 'Unable to verify data sent', default_code: 1076 }, ['REFUSED', 'Unable to verify data sent']],
    [401, { default_detail: 'Unable to verify signature sent', default_code: 1076 }, ['SIGN_IN_AGAIN', AGAIN]],
    [402, { detail: DISABLED, code: 3003 }, ['REFUSED', DISABLED]],
    [403, { default_detail: 'User does not have permission to access this resource', default_code: 1066 }, ['REFUSED', 'User does not have permission to access this resource']],
    [403, { detail: 'Feature is not enabled for this customer or this connection', default_code: 1141 }, ['REFUSED', 'Feature is not enabled for this customer or this connection']],
    [404, { default_detail: 'The requested resource does not exist.', default_code: 1011 }, ['REFUSED', 'The requested resource does not exist.']],
    [404, { error: 'Account is currently unavailable over the brokerage API.' }, ['REFUSED', 'Account is currently unavailable over the brokerage API.']],
    [409, { detail: USED, status_code: 409, code: '1170' }, ['REFUSED', USED], ['UNKNOWN_OUTCOME', UNKNOWN]],
    [400, { detail: USED, code: '1170' }, ['REFUSED', USED], ['UNKNOWN_OUTCOME', UNKNOWN]], // nobody has seen which status it has here
    [425, { detail: 'The resource is currently being populated. Please try again later.', code: 3012 }, ['REFUSED', 'The resource is currently being populated. Please try again later.']],
    [429, { detail: 'Request was throttled. Expected available in 7 seconds.', status_code: 429, code: '0000' }, ['RATE_LIMITED', BUSY]],
    [429, { detail: 'Request was throttled.', code: 'throttled' }, ['RATE_LIMITED', BUSY]],
    [500, { detail: 'Encountered an unexpected exception.', status_code: 500, code: 1000 }, ['UNREACHABLE', AWAY], ['UNKNOWN_OUTCOME', UNKNOWN]],
    [501, { error: 'The orders endpoint is not yet implemented for brokerage some-brokerage' },
      ['REFUSED', 'The orders endpoint is not yet implemented for brokerage some-brokerage'], ['UNKNOWN_OUTCOME', UNKNOWN]],
    [503, { detail: 'Unable to sync with brokerage account.', status_code: 503, code: 3002 }, ['UNREACHABLE', AWAY], ['UNKNOWN_OUTCOME', UNKNOWN]],
    [400, { detail: { units: ['A valid number is required.'] } }, ['REFUSED', NO_REASON]],
    [400, null, ['REFUSED', NO_REASON]],
  ])('reads a %i with %j', async (status, body, reading, placing = reading) => {
    answer(json(body, status));
    expect(await failure(read())).toEqual(withCode(...reading));
    expect(fetch).toHaveBeenCalledTimes(1); // no answer is worth a second try, a 429 least of all
    expect(await failure(place())).toEqual(withCode(...placing));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the status and the code of SnapTrade for the log', async () => {
    answer(json({ detail: 'No.', default_code: 1141 }, 403));
    expect((await failure(read())).cause).toEqual({ status: 403, code: 'HTTP 403, code 1141' });
    answer(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect((await failure(read())).cause).toEqual({ status: 502, code: 'HTTP 502, code none' });
  });

  it('does not repeat a key or an address from the answer', async () => {
    answer(json({ detail: `Bad signature for ${API}/trade/place?clientId=${CREDENTIALS.clientId} token=${CREDENTIALS.consumerKey}`, code: CREDENTIALS.consumerKey }, 400));
    expect((await failure(read())).message).toBe('Bad signature for');
  });

  it('is refused after a 4xx that is not JSON', async () => {
    answer(() => new Response('<html>Forbidden</html>', { status: 403 }));
    expect(await failure(place())).toEqual(withCode('REFUSED', NO_REASON));
  });

  const unreadable = (status) => ({ status, code: `HTTP ${status}, unreadable` });
  it.each([
    ['no answer in time', timeout, { name: 'TimeoutError' }], ['a lost connection', lost, { name: 'TypeError' }],
    ['a success that is cut off', () => new Response('{"brokerage_order_id":"o1","sta'), unreadable(200)],
    ['a success without a body', () => new Response(null, { status: 204 }), unreadable(204)],
    ['a success with nothing in it', json(null), unreadable(200)], ['a success that is only a text', json('ok', 201), unreadable(201)],
    ['a status that is neither', () => new Response(null, { status: 304 }), { status: 304, code: 'HTTP 304, code none' }],
  ])('knows nothing after %s, and has what the log needs', async (_name, give, cause) => {
    answer(give);
    const [reading, placing] = [await failure(read()), await failure(place())];
    expect([reading, placing]).toEqual([withCode('UNREACHABLE', AWAY), withCode('UNKNOWN_OUTCOME', UNKNOWN)]);
    expect([reading.cause, placing.cause]).toEqual([cause, cause]);
    expect(fetch).toHaveBeenCalledTimes(2); // each was sent once
  });
});
