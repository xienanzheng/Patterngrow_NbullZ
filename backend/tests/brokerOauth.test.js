import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { deleteConnection, openConnection, saveConnection } from '../brokers/connections.js';
import { BrokerError } from '../brokers/errors.js';
import { adapters, openBroker } from '../brokers/index.js';
import { finishSignIn, freshToken } from '../brokers/oauth.js';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { brokerTables, namesOneUser } from './brokerTables.js';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const [SECOND, MINUTE, DAY] = [1000, 60_000, 24 * 60 * 60_000];
const at = (offset) => new Date(NOW + offset).toISOString();
const SITE = 'https://site.test';
const CALLBACK = `${SITE}/api/broker/callback`;
const [REGISTER, TOKEN, REVOKE] = ['https://broker.test/register', 'https://broker.test/token', 'https://broker.test/revoke'];
const SECRETS = /test-(code|access|refresh|registration)|v1\./;
const RANDOM = /^[\w-]{43}$/; // 32 bytes
const AWAY = { error: 'The broker could not be reached. Please try again.', code: 'UNREACHABLE' };
const withCode = (code, message) => expect.objectContaining(message ? { code, message } : { code });
const sha256 = (text) => createHash('sha256').update(text).digest('base64url');

const json = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
const timeout = async () => { throw new DOMException('aborted: test-refresh-1', 'TimeoutError'); };
const tokens = (number, change) => ({ access_token: `test-access-${number}`, refresh_token: `test-refresh-${number}`, token_type: 'Bearer', expires_in: 7200, scope: 'read trade', ...change });

let users = 0;
let userId; // somebody else in each test, because requests are limited per user
let db;
let fake; // a broker where the reader signs in
let answers; // what each address of it gives

/** The requests to one address, with their bodies. */
const sentTo = (address) => fetch.mock.calls.filter(([url]) => url === address)
  .map(([, { body, headers }]) => (headers['Content-Type'] === 'application/json' ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body))));
const stored = () => db.rows.broker_connections;

const start = (broker = 'fake') => request(app).post(`/api/broker/connections/${broker}/start`)
  .set('Authorization', 'Bearer test-token').set('Host', 'site.test').set('X-Forwarded-Proto', 'https').send({});
/** What the reader's browser has after `start`: the state in the address it goes to, and the cookie. */
const begin = async () => {
  const res = await start();
  expect(res.status).toBe(200);
  return { state: new URL(res.body.url).searchParams.get('state'), cookie: res.headers['set-cookie'][0].split(';')[0] };
};
const comeBack = async ({ cookie, ...query }, host = 'site.test') => {
  const visit = request(app).get('/api/broker/callback').query({ iss: 'https://broker.test', ...query }).set('Host', host).set('X-Forwarded-Proto', 'https');
  const res = await (cookie ? visit.set('Cookie', cookie) : visit);
  expect(res.status).toBe(302);
  expect(res.headers.location).not.toMatch(/test-code|test-access|test-refresh|state/);
  return res.headers.location;
};
const [OK, CANCELLED, FAILED, UNKNOWN_START] = ['broker=fake&signin=ok', 'broker=fake&signin=cancelled', 'broker=fake&signin=failed', 'signin=failed']
  .map((result) => `/dashboard?tab=trading&${result}`);

beforeEach(() => {
  users += 1;
  userId = `oauth-user-${users}`;
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('BROKER_OWNER_IDS', userId);
  db = brokerTables();
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(db.from);
  vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: userId } }, error: null }));
  for (const method of ['log', 'info', 'warn', 'error']) vi.spyOn(console, method).mockImplementation(() => {});
  answers = {
    [REGISTER]: json({ client_id: 'client-1', registration_access_token: 'test-registration' }, 201),
    [TOKEN]: json(tokens(1)),
    [REVOKE]: async () => new Response(null, { status: 200 }),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation((url) => answers[url]());
  fake = {
    id: 'fake', name: 'Fake', kind: 'oauth', terms: null,
    oauth: {
      registerUrl: REGISTER, authorizeUrl: 'https://broker.test/authorize', tokenUrl: TOKEN, revokeUrl: REVOKE,
      registration: { client_name: 'Test site', token_endpoint_auth_method: 'none' },
      scope: 'read trade', extra: { resource: 'https://broker.test/api' }, issuer: 'https://broker.test', daysUntilSignIn: 14,
      granted: vi.fn(() => ({ ok: true, problem: null, revoke: false })),
    },
    listAccounts: vi.fn(async () => []),
    place: vi.fn(),
  };
  adapters.push(fake);
});
afterEach(() => {
  adapters.pop();
  expect(db.calls.filter((call) => !namesOneUser(call))).toEqual([]);
  for (const method of ['log', 'info', 'warn', 'error']) expect(JSON.stringify(console[method].mock.calls)).not.toMatch(SECRETS);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('starting to sign in', () => {
  it('registers this site and gives the page of the broker', async () => {
    const res = await start();
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['url']);
    expect(sentTo(REGISTER)).toEqual([{ client_name: 'Test site', token_endpoint_auth_method: 'none', redirect_uris: [CALLBACK] }]);
    const url = new URL(res.body.url);
    expect(url.origin + url.pathname).toBe('https://broker.test/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-1', redirect_uri: CALLBACK, response_type: 'code', code_challenge: expect.stringMatching(RANDOM), code_challenge_method: 'S256',
      state: expect.stringMatching(RANDOM), scope: 'read trade', resource: 'https://broker.test/api',
    });
  });

  it('binds it to this browser with a cookie that no script can read', async () => {
    const [cookie] = (await start()).headers['set-cookie'];
    const [value, ...attributes] = cookie.split('; ');
    expect(value).toMatch(/^pg_broker_signin=[\w-]{43}$/);
    expect(attributes.toSorted()).toEqual(['Expires=Mon, 28 Dec 2026 15:10:00 GMT', 'HttpOnly', 'Max-Age=600', 'Path=/api/broker', 'SameSite=Lax', 'Secure']);
  });

  it('works on http while developing', async () => {
    const res = await start().set('X-Forwarded-Proto', 'http').set('Host', 'localhost:4000');
    expect(new URL(res.body.url).searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/broker/callback');
    expect(res.headers['set-cookie'][0]).not.toContain('Secure');
  });

  it('takes the address that the reader sees when something forwards the request', async () => {
    const res = await start().set('X-Forwarded-Host', 'www.site.test, inner.test');
    expect(new URL(res.body.url).searchParams.get('redirect_uri')).toBe('https://www.site.test/api/broker/callback');
  });

  it('stores the state as a hash, and the rest sealed, for ten minutes', async () => {
    const { state, cookie } = await begin();
    expect(db.rows.broker_oauth_states).toEqual([
      { state_hash: sha256(state), user_id: userId, broker: 'fake', sealed: expect.stringMatching(/^v1\./), expires_at: at(10 * MINUTE), created_at: at(0) },
    ]);
    expect(JSON.stringify(db.rows)).not.toContain(state);
    expect(JSON.stringify(db.rows)).not.toContain(cookie.split('=')[1]);
  });

  describe('after earlier ones that were never finished', () => {
    const old = (change) => ({ state_hash: 'old', user_id: userId, broker: 'moomoo', sealed: 'v1.a.b.c', expires_at: at(-1), ...change });
    const hashes = () => db.rows.broker_oauth_states.map((row) => row.state_hash);
    beforeEach(() => {
      db.rows.broker_oauth_states = [old(), old({ state_hash: 'still-open', expires_at: at(MINUTE) }), old({ state_hash: 'of-another', user_id: 'user-0' })];
    });

    it('removes those of this reader that have expired', async () => {
      const { state } = await begin();
      expect(hashes()).toEqual(['still-open', 'of-another', sha256(state)]);
    });

    it('goes on when they cannot be removed', async () => {
      db.fail = ({ table, action }) => (table === 'broker_oauth_states' && action === 'delete' ? { code: 'XX000', message: 'database unavailable' } : null);
      const { state } = await begin();
      expect(hashes()).toEqual(['old', 'still-open', 'of-another', sha256(state)]);
    });
  });

  it('registers once for each address, and keeps that sealed', async () => {
    const urls = [await start(), await start(), await start().set('Host', 'other.test')].map((res) => new URL(res.body.url).searchParams);
    expect(sentTo(REGISTER).map((body) => body.redirect_uris)).toEqual([[CALLBACK], ['https://other.test/api/broker/callback']]);
    expect(new Set(urls.map((query) => query.get('state'))).size).toBe(3);
    expect(db.rows.broker_oauth_clients).toEqual([
      { broker: 'fake', redirect_uri: CALLBACK, sealed: expect.stringMatching(/^v1\./) },
      { broker: 'fake', redirect_uri: 'https://other.test/api/broker/callback', sealed: expect.stringMatching(/^v1\./) },
    ]);
    expect(JSON.stringify(db.rows)).not.toContain('test-registration');
  });

  it('keeps the first of two registrations at the same moment', async () => {
    const waiting = [];
    answers[REGISTER] = () => new Promise((resolve) => {
      waiting.push(resolve);
      if (waiting.length === 2) waiting.forEach(async (answer, i) => answer(await json({ client_id: `client-${i}` })()));
    });
    const clients = (await Promise.all([start(), start()])).map((res) => new URL(res.body.url).searchParams.get('client_id'));
    expect(sentTo(REGISTER)).toHaveLength(2);
    expect(clients).toEqual(['client-0', 'client-0']);
    expect(db.rows.broker_oauth_clients).toHaveLength(1);
  });

  it('registers again when the encryption key has changed', async () => {
    await start();
    vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 2).toString('base64'));
    answers[REGISTER] = json({ client_id: 'client-2' });
    for (let i = 0; i < 2; i += 1) expect(new URL((await start()).body.url).searchParams.get('client_id')).toBe('client-2');
    expect(sentTo(REGISTER)).toHaveLength(2);
    expect(db.rows.broker_oauth_clients).toHaveLength(1);
  });

  it.each([
    ['no answer', timeout, 502, AWAY], ['a failure', json({}, 500), 502, AWAY], ['no ID', json({ client_name: 'Test site' }), 502, AWAY],
    ['an ID that is no text', json({ client_id: 5 }), 502, AWAY],
    ['too many requests', json({}, 429), 429, { error: 'The broker is getting too many requests. Please try again shortly.', code: 'RATE_LIMITED' }],
  ])('stores nothing when registering ends in %s', async (_name, answer, status, body) => {
    answers[REGISTER] = answer;
    const res = await start();
    expect([res.status, res.body]).toEqual([status, body]);
    expect([db.rows.broker_oauth_clients, db.rows.broker_oauth_states]).toEqual([[], []]);
  });

  it('is only for listed users', async () => {
    vi.stubEnv('BROKER_OWNER_IDS', '');
    const res = await start();
    expect([res.status, res.body]).toEqual([422, { error: 'Your sign-in can only use practice accounts on this site.', code: 'REFUSED' }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is not for a broker that takes keys', async () => {
    const res = await start('alpaca');
    expect([res.status, res.body]).toEqual([404, { error: 'Alpaca is not connected by signing in there.', code: 'NOT_FOUND' }]);
  });

  it.each([
    ['without an encryption key', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', '')],
    ['before the SQL has been run', () => { db.fail = ({ table }) => (table.startsWith('broker_oauth') ? { code: 'PGRST205', message: 'no table' } : null); }],
  ])('says that it is not set up %s, and registers nothing', async (_name, change) => {
    change();
    const res = await start();
    expect([res.status, res.body]).toEqual([503, { error: 'Broker connections are not set up on this site yet.', code: 'NOT_SET_UP' }]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('coming back from the broker', () => {
  it('exchanges the code and stores the tokens sealed', async () => {
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(OK);
    expect(sentTo(TOKEN)).toEqual([{
      grant_type: 'authorization_code', code: 'test-code', client_id: 'client-1', redirect_uri: CALLBACK, code_verifier: expect.stringMatching(RANDOM),
      resource: 'https://broker.test/api',
    }]);
    expect(fetch.mock.lastCall[1]).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(fake.oauth.granted).toHaveBeenCalledExactlyOnceWith('read trade', 'read trade');
    expect(stored()).toEqual([expect.objectContaining({
      user_id: userId, broker: 'fake', is_paper: false, needs_sign_in: false, token_version: 0, sign_in_ends_at: at(14 * DAY), key_id: null,
    })]);
    expect(JSON.stringify(db.rows)).not.toMatch(/test-access|test-refresh/);
    expect((await openConnection(userId, 'fake')).credentials).toEqual({
      clientId: 'client-1', accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: NOW + 7200 * SECOND, scope: 'read trade',
    });
    const { body } = await request(app).get('/api/broker/connections').set('Authorization', 'Bearer test-token');
    expect(body.connections).toEqual([{ broker: 'fake', isPaper: false, label: null, connectedAt: expect.any(String), needsSignIn: false, signInEnds: expect.any(String) }]);
    expect(Date.parse(body.connections[0].signInEnds)).toBe(NOW + 14 * DAY);
  });

  it('proves with the verifier that the same site asked', async () => {
    const { body, headers } = await start();
    const query = new URL(body.url).searchParams;
    await comeBack({ state: query.get('state'), cookie: headers['set-cookie'][0].split(';')[0], code: 'test-code' });
    expect(sha256(sentTo(TOKEN)[0].code_verifier)).toBe(query.get('code_challenge'));
  });

  it.each([undefined, null])('stores the scope that was asked for when the broker names %s, and no day when a sign-in does not end', async (scope) => {
    answers[TOKEN] = json(tokens(1, { scope }));
    fake.oauth.daysUntilSignIn = null;
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(OK);
    expect(fake.oauth.granted).toHaveBeenCalledExactlyOnceWith(scope, 'read trade'); // whether that is enough is for the adapter to say
    expect((await openConnection(userId, 'fake')).credentials.scope).toBe('read trade');
    expect(stored()).toEqual([expect.objectContaining({ sign_in_ends_at: null })]);
  });

  describe('where the adapter checks a new connection', () => {
    const REVOKED = [{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }];

    it('stores what it gives with the tokens, also after they are renewed', async () => {
      fake.oauth.check = vi.fn(async () => ({ seen: 'this' }));
      expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(OK);
      expect(fake.oauth.check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accessToken: 'test-access-1', scope: 'read trade' }));
      answers[TOKEN] = json(tokens(2));
      expect(await freshToken(userId, fake, 'test-access-1')).toBe('test-access-2');
      expect((await openConnection(userId, 'fake')).credentials).toMatchObject({ accessToken: 'test-access-2', seen: 'this' });
    });

    it.each([
      ['mode', new BrokerError('SIGN_IN_AGAIN', 'Another mode.', { cause: { code: 'OTHER_MODE' } })], ['failed', new BrokerError('UNREACHABLE')], ['failed', new TypeError('test-access-1')],
    ])('stores nothing, takes the access back and says "%s" when it throws', async (result, error) => {
      fake.oauth.check = async () => { expect(stored()).toEqual([]); throw error; };
      expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(`/dashboard?tab=trading&broker=fake&signin=${result}`);
      expect(sentTo(REVOKE)).toEqual(REVOKED);
      expect(stored()).toEqual([]);
    });
  });

  it('takes the place of a connection that needs a new sign-in', async () => {
    await saveConnection(userId, 'fake', { credentials: { accessToken: 'test-access-0' }, isPaper: false });
    Object.assign(stored()[0], { needs_sign_in: true, token_version: 4, refresh_lease_until: at(20 * SECOND) });
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(OK);
    expect(stored()).toEqual([expect.objectContaining({ needs_sign_in: false, token_version: 0, refresh_lease_until: null })]);
    expect(await freshToken(userId, fake)).toBe('test-access-1');
  });

  it('has in the log that a broker did not say who it is, where it should, and goes on', async () => {
    expect(await comeBack({ ...await begin(), code: 'test-code', iss: undefined })).toBe(OK);
    expect(console.warn.mock.calls).toEqual([['Fake did not say in its answer who it is (no iss).']]);
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(OK);
    fake.oauth.issuer = null; // a broker that never says so
    expect(await comeBack({ ...await begin(), code: 'test-code', iss: undefined })).toBe(OK);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('says that the reader pressed cancel there', async () => {
    expect(await comeBack({ ...await begin(), error: 'access_denied' })).toBe(CANCELLED);
    expect(sentTo(TOKEN)).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it.each([
    ['a state nobody started', async () => ({ ...await begin(), state: 'x'.repeat(43) }), UNKNOWN_START],
    ['no state', async () => ({ ...await begin(), state: undefined }), UNKNOWN_START],
    ['a state that is no text', async () => ({ ...await begin(), state: ['a', 'b'] }), UNKNOWN_START],
    ['a state of ten minutes ago', async () => { const begun = await begin(); vi.setSystemTime(NOW + 10 * MINUTE); return begun; }, UNKNOWN_START],
    ['the encryption key changed meanwhile', async () => { const begun = await begin(); vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 2).toString('base64')); return begun; }, UNKNOWN_START],
    ['the cookie of another browser', async () => ({ ...await begin(), cookie: `pg_broker_signin=${'x'.repeat(43)}` }), FAILED],
    ['the cookie of another start', async () => ({ ...await begin(), cookie: (await begin()).cookie }), FAILED],
    ['no cookie', async () => ({ ...await begin(), cookie: undefined }), FAILED],
    ['a cancel without the cookie', async () => ({ ...await begin(), cookie: undefined, code: undefined, error: 'access_denied' }), FAILED],
    ['another error', async () => ({ ...await begin(), error: 'server_error' }), FAILED],
    ['no code', async () => ({ ...await begin(), code: undefined }), FAILED],
    ['the name of another broker', async () => ({ ...await begin(), iss: 'https://other.test' }), FAILED],
    ['a user who is not listed any more', async () => { const begun = await begin(); vi.stubEnv('BROKER_OWNER_IDS', 'user-0'); return begun; }, FAILED],
  ])('saves nothing and asks for no token after %s', async (_name, prepare, location) => {
    expect(await comeBack({ code: 'test-code', ...await prepare() })).toBe(location);
    expect(sentTo(TOKEN)).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('saves nothing at another address of this site than the one it started from', async () => {
    expect(await comeBack({ ...await begin(), code: 'test-code' }, 'other.test')).toBe(FAILED);
    expect(sentTo(TOKEN)).toEqual([]);
  });

  it('takes a state once, also when the first try had the wrong cookie', async () => {
    const begun = await begin();
    expect(await comeBack({ ...begun, code: 'test-code' })).toBe(OK);
    expect(await comeBack({ ...begun, code: 'test-code' })).toBe(UNKNOWN_START);
    const next = await begin();
    expect(await comeBack({ state: next.state, code: 'test-code' })).toBe(FAILED);
    expect(await comeBack({ ...next, code: 'test-code' })).toBe(UNKNOWN_START);
    expect(sentTo(TOKEN)).toHaveLength(1);
    expect(db.rows.broker_oauth_states).toEqual([]);
  });

  it('takes a state once when it comes twice at the same moment', async () => {
    const begun = { ...await begin(), code: 'test-code' };
    expect((await Promise.all([comeBack(begun), comeBack(begun)])).toSorted()).toEqual([OK, UNKNOWN_START]);
    expect(sentTo(TOKEN)).toHaveLength(1);
  });

  it.each([
    ['no answer', timeout], ['a failure', json({}, 500)], ['a code that is used up', json({ error: 'invalid_grant' }, 400)], ['no JSON', async () => new Response('<html>')],
    ['null', json(null)], ['no access token', json(tokens(1, { access_token: undefined }))], ['no refresh token', json(tokens(1, { refresh_token: '' }))],
    ['no time', json(tokens(1, { expires_in: undefined }))], ['an error with a 200', json({ error: 'invalid_request', error_description: 'test-code' })],
  ])('saves nothing when the exchange ends in %s', async (_name, answer) => {
    answers[TOKEN] = answer;
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(FAILED);
    const [{ code_verifier: verifier }, ...more] = sentTo(TOKEN);
    expect(more).toEqual([]);
    expect(stored()).toEqual([]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(console.warn.mock.calls)).not.toContain(verifier);
  });

  it.each([[true, [{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }]], [false, []]])('saves nothing of a grant the adapter does not want, and takes it back when it says so (%j)', async (revoke, revoked) => {
    fake.oauth.granted.mockReturnValue({ ok: false, problem: 'It may send orders by itself.', revoke });
    expect(await comeBack({ ...await begin(), code: 'test-code' })).toBe(FAILED);
    expect(stored()).toEqual([]);
    expect(sentTo(REVOKE)).toEqual(revoked);
    expect(console.warn.mock.calls).toEqual([['The sign-in at Fake was not kept:', 'It may send orders by itself.']]);
  });

  it('gives nothing away when the database fails', async () => {
    const begun = await begin();
    db.fail = () => ({ code: 'XX000', message: 'secret-host unavailable' });
    expect(await comeBack({ ...begun, code: 'test-code' })).toBe(UNKNOWN_START);
    db.fail = ({ table }) => (table === 'broker_connections' ? { code: 'XX000', message: 'secret-host unavailable' } : null);
    expect(await comeBack({ ...begun, code: 'test-code' })).toBe(FAILED);
    expect(console.error.mock.calls).toEqual([['Signing in at a broker failed:', 'XX000'], ['Signing in at a broker failed:', 'XX000']]);
  });

  it('tells which broker it was, and how it went', async () => {
    const { state, cookie } = await begin();
    expect(await finishSignIn({ query: { state, code: 'test-code' }, cookie: cookie.split('=')[1], origin: SITE })).toEqual({ broker: 'fake', result: 'ok' });
    expect(await finishSignIn({ query: {}, cookie: undefined, origin: SITE })).toEqual({ broker: null, result: 'failed' });
  });
});

describe('freshToken', () => {
  const connect = async (life = 0, change = {}) => {
    const credentials = { clientId: 'client-1', accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: NOW + life, scope: 'read trade', ...change };
    await saveConnection(userId, 'fake', { credentials, isPaper: false, signInEnds: at(14 * DAY) });
  };
  const fresh = (refused) => freshToken(userId, fake, refused);
  const credentials = async () => (await openConnection(userId, 'fake')).credentials;
  beforeEach(() => { answers[TOKEN] = json(tokens(2)); });

  it('uses a token that is good for over 60 seconds', async () => {
    await connect(MINUTE + 1);
    expect(await fresh()).toBe('test-access-1');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('renews one that is not, and saves both tokens', async () => {
    await connect(MINUTE);
    expect(await fresh()).toBe('test-access-2');
    expect(sentTo(TOKEN)).toEqual([{ grant_type: 'refresh_token', refresh_token: 'test-refresh-1', client_id: 'client-1', resource: 'https://broker.test/api' }]);
    expect(await credentials()).toEqual({
      clientId: 'client-1', accessToken: 'test-access-2', refreshToken: 'test-refresh-2', expiresAt: NOW + 7200 * SECOND, scope: 'read trade',
    });
    expect(stored()).toEqual([expect.objectContaining({ token_version: 1, refresh_lease_until: null, needs_sign_in: false, sign_in_ends_at: at(14 * DAY) })]);
    expect(await fresh()).toBe('test-access-2');
    expect(sentTo(TOKEN)).toHaveLength(1);
  });

  it.each([undefined, null, ''])('keeps the refresh token when the broker gives no new one (%j)', async (none) => {
    await connect();
    answers[TOKEN] = json(tokens(2, { refresh_token: none, scope: null }));
    await fresh();
    expect(await credentials()).toMatchObject({ accessToken: 'test-access-2', refreshToken: 'test-refresh-1', scope: 'read trade' });
  });

  it('renews once for two requests at the same moment', async () => {
    await connect();
    expect(await Promise.all([fresh(), fresh(), fresh()])).toEqual(['test-access-2', 'test-access-2', 'test-access-2']);
    expect(sentTo(TOKEN)).toHaveLength(1);
  });

  it('takes a lease of 30 seconds before it asks', async () => {
    await connect();
    answers[TOKEN] = async () => {
      expect(stored()).toEqual([expect.objectContaining({ refresh_lease_until: at(30 * SECOND), token_version: 0 })]);
      return json(tokens(2))();
    };
    expect(await fresh()).toBe('test-access-2');
  });

  describe('when the new tokens cannot be saved', () => {
    const DOWN = { code: 'XX000', message: 'database unavailable' };
    /** `answer(try, values)` is the error of each try to save tokens. Gives how many there were. */
    const failToSave = (answer) => {
      let tries = 0;
      db.fail = ({ action, values }) => (action === 'update' && values.credentials ? answer(tries += 1, values) : null);
      return () => tries;
    };
    beforeEach(() => connect());

    it('tries three times, because the old ones may be used up', async () => {
      const tries = failToSave((number) => (number < 3 ? DOWN : null));
      expect(await fresh()).toBe('test-access-2');
      expect(tries()).toBe(3);
      expect(await credentials()).toMatchObject({ accessToken: 'test-access-2', refreshToken: 'test-refresh-2' });
      expect(sentTo(TOKEN)).toHaveLength(1);
    });

    it('gives none out after that, and releases the lease', async () => {
      const tries = failToSave(() => DOWN);
      await expect(fresh()).rejects.toMatchObject({ code: 'XX000' });
      expect(tries()).toBe(3);
      expect(stored()).toEqual([expect.objectContaining({ refresh_lease_until: null, token_version: 0, needs_sign_in: false })]);
    });

    it('finds them when they were saved and only the answer was lost', async () => {
      failToSave((number, values) => (number === 1 ? Object.assign(stored()[0], values) && DOWN : null));
      expect(await fresh()).toBe('test-access-2');
      expect(stored()).toEqual([expect.objectContaining({ token_version: 1 })]);
      expect(sentTo(TOKEN)).toHaveLength(1);
    });
  });

  it.each([
    ['no answer', timeout, 'UNREACHABLE'], ['a failure', json({}, 502), 'UNREACHABLE'], ['no JSON', async () => new Response('<html>'), 'UNREACHABLE'],
    ['no token', json({ token_type: 'Bearer' }), 'UNREACHABLE'], ['another error', json({ error: 'invalid_client' }, 401), 'UNREACHABLE'],
    ['too many requests', json({}, 429), 'RATE_LIMITED'],
  ])('releases the lease after %s, so the next request can try', async (_name, answer, code) => {
    await connect();
    answers[TOKEN] = answer;
    await expect(fresh()).rejects.toThrow(withCode(code));
    expect(stored()).toEqual([expect.objectContaining({ refresh_lease_until: null, token_version: 0, needs_sign_in: false })]);
    answers[TOKEN] = json(tokens(2));
    expect(await fresh()).toBe('test-access-2');
  });

  it.each([400, 401, 200])('asks for a new sign-in when the refresh token is over (HTTP %i)', async (status) => {
    await connect();
    answers[TOKEN] = json({ error: 'invalid_grant', error_description: 'test-refresh-1 expired' }, status);
    await expect(fresh()).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
    expect(stored()).toEqual([expect.objectContaining({ needs_sign_in: true, token_version: 0 })]);
    await expect(fresh()).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
    expect(sentTo(TOKEN)).toHaveLength(1);
  });

  it('looks at what was granted after each renewal too, against what was granted before', async () => {
    await connect(0, { scope: 'read' });
    await fresh();
    expect(fake.oauth.granted).toHaveBeenCalledExactlyOnceWith('read trade', 'read');
  });

  it.each([[true, [{ token: 'test-refresh-2', token_type_hint: 'refresh_token', client_id: 'client-1' }]], [false, []]])('ends the connection when a renewal grants what the adapter does not want (%j)', async (revoke, revoked) => {
    await connect();
    fake.oauth.granted.mockReturnValue({ ok: false, problem: 'It may send orders by itself.', revoke });
    await expect(fresh()).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
    expect(sentTo(REVOKE)).toEqual(revoked);
    expect(stored()).toEqual([expect.objectContaining({ needs_sign_in: true, token_version: 0 })]);
  });

  it('takes over a lease that was never released, after its 30 seconds', async () => {
    await connect();
    stored()[0].refresh_lease_until = at(-1);
    expect(await fresh()).toBe('test-access-2');
  });

  describe('while another request has the lease', () => {
    beforeEach(async () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      await connect();
      stored()[0].refresh_lease_until = at(30 * SECOND);
    });

    it('waits for its tokens', async () => {
      const waiting = fresh();
      await vi.advanceTimersByTimeAsync(5 * SECOND);
      await (await openConnection(userId, 'fake')).save({ accessToken: 'test-access-3', expiresAt: NOW + 7200 * SECOND });
      await vi.advanceTimersByTimeAsync(SECOND);
      expect(await waiting).toBe('test-access-3');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('waits for 10 seconds at most', async () => {
      const waiting = fresh().then(() => null, (error) => error);
      let answer;
      waiting.then((error) => { answer = error; });
      await vi.advanceTimersByTimeAsync(9.5 * SECOND);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(SECOND);
      expect(answer).toEqual(withCode('UNREACHABLE'));
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it('does not bring back a connection that was removed while it asked, and does not use its token', async () => {
    await connect();
    answers[TOKEN] = async () => { await deleteConnection(userId, 'fake'); return json(tokens(2))(); };
    expect(await fresh()).toBeNull();
    expect(stored()).toEqual([]);
  });

  it('uses the tokens of a sign-in that was made while it asked', async () => {
    await connect();
    answers[TOKEN] = async () => { await connect(7200 * SECOND, { accessToken: 'test-access-new' }); return json(tokens(2))(); };
    expect(await fresh()).toBe('test-access-new');
  });

  it('renews a token that the broker refused, however long it was good for', async () => {
    await connect(7200 * SECOND);
    expect(await fresh('test-access-1')).toBe('test-access-2');
    expect(await fresh('test-access-1')).toBe('test-access-2');
    expect(sentTo(TOKEN)).toHaveLength(1);
  });
});

describe('a broker with tokens, once it is open', () => {
  const REFUSED = new BrokerError('SIGN_IN_AGAIN');
  const open = async () => {
    await saveConnection(userId, 'fake', {
      credentials: { clientId: 'client-1', accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: NOW + 7200 * SECOND, scope: 'read' }, isPaper: false,
    });
    return openBroker(userId, 'fake');
  };
  const usedTokens = (method) => fake[method].mock.calls.map(([{ credentials }]) => credentials.accessToken);
  beforeEach(() => { answers[TOKEN] = json(tokens(2)); });

  it('gives the adapter a fresh token and what was granted', async () => {
    const opened = await open();
    await opened.ask('listAccounts', 'a');
    expect(fake.listAccounts).toHaveBeenCalledExactlyOnceWith(
      { credentials: expect.objectContaining({ accessToken: 'test-access-1', scope: 'read' }), isPaper: false, save: expect.any(Function) }, 'a',
    );
    await saveConnection(userId, 'fake', { credentials: { clientId: 'client-1', refreshToken: 'test-refresh-1', expiresAt: NOW }, isPaper: false });
    await (await openBroker(userId, 'fake')).ask('listAccounts');
    expect(usedTokens('listAccounts')).toEqual(['test-access-1', 'test-access-2']);
  });

  it('reads once more with a new token when the broker refuses the old one', async () => {
    const opened = await open();
    fake.listAccounts.mockRejectedValueOnce(REFUSED).mockRejectedValueOnce(REFUSED).mockResolvedValue(['account']);
    expect(await Promise.all([opened.ask('listAccounts'), opened.ask('listAccounts')])).toEqual([['account'], ['account']]);
    expect(usedTokens('listAccounts')).toEqual(['test-access-1', 'test-access-1', 'test-access-2', 'test-access-2']);
    expect(sentTo(TOKEN)).toHaveLength(1);
    expect(stored()[0].needs_sign_in).toBe(false);
  });

  it('asks for a new sign-in when the new token is refused too', async () => {
    const opened = await open();
    fake.listAccounts.mockRejectedValue(REFUSED);
    await expect(opened.ask('listAccounts')).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
    expect(fake.listAccounts).toHaveBeenCalledTimes(2);
    expect(stored()[0].needs_sign_in).toBe(true);
  });

  it.each([['place', 'sent'], ['answer', 'sent'], ['cancel', 'cancelled']])('never sends %s a second time, and leaves it to the next read to get a new token', async (method, done) => {
    const opened = await open();
    const cause = { code: 'HTTP 401, code none' };
    fake[method] = vi.fn(async () => { throw new BrokerError('SIGN_IN_AGAIN', undefined, { cause }); });
    // The connection is not marked, so nobody has to connect again.
    const error = await opened.ask(method).catch((problem) => problem);
    expect(error).toEqual(withCode('SIGN_IN_AGAIN', `Fake did not accept the sign-in just now, so nothing was ${done}. Please try again.`));
    expect(error.cause).toBe(cause); // for the log
    expect(fake[method]).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(stored()[0].needs_sign_in).toBe(false);

    fake.listAccounts.mockRejectedValueOnce(REFUSED).mockResolvedValueOnce(['account']);
    expect(await (await openBroker(userId, 'fake')).ask('listAccounts')).toEqual(['account']);
    expect(usedTokens('listAccounts')).toEqual(['test-access-1', 'test-access-2']);
  });

  it.each(['listAccounts', 'place'])('gives the access back at once when %s finds another mode', async (method) => {
    const opened = await open();
    fake[method] = vi.fn(async () => { throw new BrokerError('SIGN_IN_AGAIN', 'Another mode.', { cause: { code: 'OTHER_MODE' } }); });
    await expect(opened.ask(method)).rejects.toThrow(withCode('SIGN_IN_AGAIN', 'Another mode.'));
    expect(fake[method]).toHaveBeenCalledTimes(1);
    expect(sentTo(TOKEN)).toEqual([]);
    expect(sentTo(REVOKE)).toEqual([{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }]);
    expect(stored()[0].needs_sign_in).toBe(true);
  });

  it('is not opened for a user who is not listed any more, and nothing is renewed', async () => {
    await open();
    vi.stubEnv('BROKER_OWNER_IDS', '');
    vi.setSystemTime(NOW + 3 * 60 * MINUTE);
    await expect(openBroker(userId, 'fake')).rejects.toThrow(withCode('REFUSED'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers 404 without a connection', async () => {
    await expect(openBroker(userId, 'fake')).rejects.toThrow(withCode('NOT_FOUND', 'Fake is not connected.'));
  });
});

describe('disconnecting', () => {
  const disconnect = () => request(app).delete('/api/broker/connections/fake').set('Authorization', 'Bearer test-token');
  beforeEach(async () => {
    await comeBack({ ...await begin(), code: 'test-code' });
    vi.stubEnv('BROKER_OWNER_IDS', ''); // a user who was listed can still take the access back
  });

  it('takes the access back at a broker that has an address for that', async () => {
    expect((await disconnect()).status).toBe(204);
    expect(sentTo(REVOKE)).toEqual([{ token: 'test-refresh-1', token_type_hint: 'refresh_token', client_id: 'client-1' }]);
    expect(stored()).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['the broker does not answer', () => { answers[REVOKE] = timeout; }],
    ['the tokens do not open', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 2).toString('base64'))],
  ])('removes the connection here also when %s', async (_name, change) => {
    change();
    expect((await disconnect()).status).toBe(204);
    expect(stored()).toEqual([]);
  });

  it('only removes it here where the broker has no such address', async () => {
    fake.oauth.revokeUrl = null;
    expect((await disconnect()).status).toBe(204);
    expect(sentTo(REVOKE)).toEqual([]);
    expect(stored()).toEqual([]);
  });
});
