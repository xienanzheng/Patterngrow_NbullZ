import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteConnection, listConnections, openConnection, saveConnection } from '../brokers/connections.js';
import { seal, unseal } from '../brokers/secretBox.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const NEW_COLUMNS = ['credentials', 'label', 'needs_sign_in', 'updated_at', 'token_version', 'refresh_lease_until', 'sign_in_ends_at'];
const KEYS = { keyId: 'test-id', secretKey: 'test-value' };
const NOW = '2026-12-26T12:00:00.000Z';

let table; // the rows of broker_connections
let calls; // what was asked of the database
let missing; // columns this database does not have yet
let failure; // { action: error } for a database that fails

/** The part of the Supabase client that connections.js uses, over the rows in `table`. */
function run(call) {
  const { action, columns = [], values = {}, filters, filled } = call;
  if (failure[action]) return { data: null, ...failure[action] };
  const unknown = [...columns, ...Object.keys(values)].find((column) => missing.includes(column));
  if (unknown) return { data: null, error: { code: action === 'select' ? '42703' : 'PGRST204', message: `no column ${unknown}` }, status: 400 };
  const found = table.filter((row) => Object.entries(filters).every(([column, value]) => row[column] === value) && (!filled || row[filled] != null));
  if (action === 'update') found.forEach((row) => Object.assign(row, values));
  if (action === 'delete') table = table.filter((row) => !found.includes(row));
  if (action === 'upsert') {
    const old = table.find((row) => row.user_id === values.user_id && row.broker === values.broker);
    if (old) Object.assign(old, values);
    else table.push({ key_id: null, secret_key: null, ...values });
  }
  const read = found.map((row) => (columns.includes('*') ? { ...row } : Object.fromEntries(columns.map((column) => [column, row[column]]))));
  return { data: call.single ? read[0] ?? null : read, error: null };
}

function from(name) {
  const call = { name, action: 'select', filters: {} };
  calls.push(call);
  const query = {
    select: (text) => Object.assign(call, { columns: text.split(', ') }) && query,
    update: (values) => Object.assign(call, { action: 'update', values }) && query,
    upsert: (values, options) => Object.assign(call, { action: 'upsert', values, options }) && query,
    delete: () => Object.assign(call, { action: 'delete' }) && query,
    eq: (column, value) => Object.assign(call.filters, { [column]: value }) && query,
    or: (parts) => Object.assign(call, { or: parts }) && query,
    not: (...filter) => {
      expect(filter.slice(1)).toEqual(['is', null]);
      return Object.assign(call, { filled: filter[0] }) && query;
    },
    order: (column) => Object.assign(call, { order: column }) && query,
    maybeSingle: () => Object.assign(call, { single: true }) && query,
    then: (resolve, reject) => Promise.resolve().then(() => run(call)).then(resolve, reject),
  };
  return query;
}

const plainRow = (change = {}) => ({
  id: 'row-1', user_id: 'user-1', broker: 'alpaca', key_id: KEYS.keyId, secret_key: KEYS.secretKey, is_paper: true, created_at: '2026-11-01T09:00:00Z',
  credentials: null, label: null, needs_sign_in: false, updated_at: null, token_version: 0, refresh_lease_until: null, sign_in_ends_at: null, ...change,
});
const sealedRow = (change = {}) => plainRow({
  key_id: null, secret_key: null, credentials: seal(KEYS, 'user-1:alpaca'), label: 'Practice account', ...change,
});
/** The table before broker_accounts.sql has been run. */
const oldDatabase = () => {
  missing = NEW_COLUMNS;
  table = [Object.fromEntries(Object.entries(plainRow()).filter(([column]) => !NEW_COLUMNS.includes(column)))];
};
const opened = async (...args) => {
  const connection = await openConnection(...args);
  const isFunction = ([, value]) => typeof value === 'function';
  expect(Object.entries(connection).filter(isFunction).map(([name]) => name).toSorted()).toEqual(['releaseLease', 'save', 'signInNeeded', 'takeLease']);
  return Object.fromEntries(Object.entries(connection).filter((entry) => !isFunction(entry)));
};
const withCode = (code) => expect.objectContaining({ code });
/** What the client gives for an answer of the database, and for none. */
const FAILED = { error: { code: 'XX000', message: 'database unavailable' }, status: 500 };
const NO_ANSWER = { error: { code: '', message: 'TypeError: fetch failed' }, status: 0 };

beforeEach(() => {
  [table, calls, missing, failure] = [[], [], [], {}];
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(from);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  // Whatever happened, no credential was logged or in the address of a query, and no query was for everybody's rows.
  expect(JSON.stringify(console.warn.mock.calls)).not.toMatch(/test-id|test-value|v1\./);
  for (const { name, action, filters, values } of calls) {
    expect(name).toBe('broker_connections');
    expect(JSON.stringify(filters)).not.toMatch(/test-id|test-value|newer|v1\./);
    expect(action === 'upsert' ? values.user_id : filters.user_id).toMatch(/^user-\d$/);
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('saveConnection', () => {
  it('stores the credentials sealed, for this user and broker only', async () => {
    await saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: 'Practice account' });
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toEqual({ onConflict: 'user_id,broker' });
    expect(JSON.stringify(calls)).not.toMatch(/test-id|test-value|keyId|secretKey/);
    expect(table).toEqual([{
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), user_id: 'user-1', broker: 'alpaca', is_paper: true, label: 'Practice account',
      credentials: expect.stringMatching(/^v1\./), key_id: null, secret_key: null, needs_sign_in: false, created_at: NOW, updated_at: NOW,
      token_version: 0, refresh_lease_until: null, sign_in_ends_at: null,
    }]);
    expect(unseal(table[0].credentials, 'user-1:alpaca')).toEqual(KEYS);
    expect(() => unseal(table[0].credentials, 'user-2:alpaca')).toThrow(withCode('SIGN_IN_AGAIN'));
  });

  it('replaces everything of the connection before it', async () => {
    const [lease, ends] = ['2026-12-26T12:00:20.000Z', '2027-01-09T12:00:00.000Z'];
    table = [plainRow({ label: 'Old account', needs_sign_in: true, token_version: 7, refresh_lease_until: lease, sign_in_ends_at: '2026-12-26T11:00:00Z' })];
    await saveConnection('user-1', 'alpaca', { credentials: { keyId: 'new' }, isPaper: false, signInEnds: ends });
    expect(table).toEqual([expect.objectContaining({
      key_id: null, secret_key: null, label: null, is_paper: false, needs_sign_in: false, created_at: NOW,
      token_version: 0, refresh_lease_until: null, sign_in_ends_at: ends,
    })]);
    expect(unseal(table[0].credentials, 'user-1:alpaca')).toEqual({ keyId: 'new' });
  });

  it('says that it is not set up without a key, before it asks the database', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toThrow(withCode('NOT_SET_UP'));
    expect(calls).toEqual([]);
  });

  it.each(['PGRST204', '42703'])('says that it is not set up on a database without the new columns (%s)', async (code) => {
    failure = { upsert: { error: { code, message: "Could not find the 'credentials' column" } } };
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toThrow(withCode('NOT_SET_UP'));
  });

  it('does not hide another failure', async () => {
    failure = { upsert: FAILED };
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toEqual(FAILED.error);
  });
});

describe('openConnection', () => {
  it('opens a sealed connection', async () => {
    table = [sealedRow()];
    expect(await opened('user-1', 'alpaca')).toEqual({ broker: 'alpaca', isPaper: true, label: 'Practice account', credentials: KEYS });
    expect(calls.map((call) => call.action)).toEqual(['select']);
  });

  it('is null without a connection to this broker', async () => {
    table = [sealedRow()];
    expect(await openConnection('user-1', 'moomoo')).toBeNull();
    expect(await openConnection('user-2', 'alpaca')).toBeNull();
  });

  it('opens keys an earlier version saved as plain text, and seals them in the same step', async () => {
    table = [plainRow()];
    expect(await opened('user-1', 'alpaca')).toEqual({ broker: 'alpaca', isPaper: true, label: null, credentials: KEYS });
    expect(calls[1]).toMatchObject({ action: 'update', filters: { id: 'row-1', user_id: 'user-1' }, filled: 'key_id' });
    expect(table).toEqual([plainRow({ key_id: null, secret_key: null, credentials: expect.stringMatching(/^v1\./), updated_at: NOW })]);
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: KEYS });
    expect(calls.map((call) => call.action)).toEqual(['select', 'update', 'select']);
  });

  it('prefers plain-text keys to sealed ones, because an earlier version saved them later', async () => {
    table = [sealedRow({ key_id: 'newer-id', secret_key: 'newer-value' })];
    const credentials = { keyId: 'newer-id', secretKey: 'newer-value' };
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials });
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials });
    expect(table[0]).toMatchObject({ key_id: null, secret_key: null });
  });

  it('opens plain-text keys without an encryption key, and leaves them as they are', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    table = [plainRow()];
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: KEYS });
    expect(calls.map((call) => call.action)).toEqual(['select']);
    expect(table).toEqual([plainRow()]);
  });

  it.each([
    [{ error: { code: 'XX000', message: 'failed at test-id' }, status: 500 }, 500], [NO_ANSWER, 'no answer'],
  ])('opens plain-text keys that could not be sealed, and logs why', async (answer, logged) => {
    table = [plainRow()];
    failure = { update: answer };
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: KEYS });
    expect(table).toEqual([plainRow()]);
    expect(console.warn.mock.calls).toEqual([['Plain broker keys could not be sealed:', logged]]);
  });

  // A practice run may use the database of the live site, where the old keys still work.
  it.each([
    ['is in effect', 'http://localhost:4010', undefined, true], ['is not set', '', undefined, false],
    ['is not used', 'https://localhost:4010', undefined, false], ['is not used on Vercel', 'http://localhost:4010', '1', false],
  ])('while BROKER_TEST_SERVER %s, a row with plain-text keys', async (_name, server, vercel, isLeft) => {
    vi.stubEnv('BROKER_TEST_SERVER', server);
    vi.stubEnv('VERCEL', vercel);
    vi.resetModules();
    const [{ openConnection: openNow }, { supabaseAdmin: client }] = await Promise.all([import('../brokers/connections.js'), import('../utils/supabaseClient.js')]);
    vi.spyOn(client, 'from').mockImplementation(from);
    table = [plainRow()];
    const connection = await openNow('user-1', 'alpaca');
    expect(connection.credentials).toEqual(KEYS);
    await connection.signInNeeded();
    if (isLeft) {
      expect(table).toEqual([plainRow()]);
      expect(calls.map((call) => call.action)).toEqual(['select']);
      table = [sealedRow()];
      await (await openNow('user-1', 'alpaca')).signInNeeded(); // a connection that was made for practice
      expect(table).toEqual([sealedRow({ credentials: expect.any(String), needs_sign_in: true, updated_at: NOW })]);
    } else {
      expect(table).toEqual([plainRow({ key_id: null, secret_key: null, credentials: expect.stringMatching(/^v1\./), updated_at: NOW, needs_sign_in: true })]);
    }
  });

  it('does not seal old plain-text keys over credentials that were renewed meanwhile', async () => {
    table = [plainRow()];
    const renewed = { accessToken: 'test-value-2' };
    // Another request is faster: when this one comes to seal the keys, they are gone.
    failure = { get update() { table = [sealedRow({ credentials: seal(renewed, 'user-1:alpaca') })]; return null; } };
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: KEYS });
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: renewed });
  });

  it('opens on a database without the new columns', async () => {
    oldDatabase();
    expect(await opened('user-1', 'alpaca')).toEqual({ broker: 'alpaca', isPaper: true, label: null, credentials: KEYS });
    expect(table[0]).toMatchObject({ key_id: 'test-id', secret_key: 'test-value' });
  });

  it.each([
    ['the key has changed', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 2).toString('base64'))],
    ['the key is lost', () => vi.stubEnv('BROKER_ENCRYPTION_KEY', undefined)],
    ['the row belongs to another account', () => { table[0].credentials = seal(KEYS, 'user-2:alpaca'); }],
    ['nothing is stored', () => { table[0].credentials = null; }],
    ['the broker asked for a new sign-in', async () => (await openConnection('user-1', 'alpaca')).signInNeeded()],
  ])('asks for a new sign-in when %s', async (_name, change) => {
    table = [sealedRow()];
    await change();
    await expect(openConnection('user-1', 'alpaca')).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
  });

  it('does not hide a database failure as a missing connection', async () => {
    failure = { select: FAILED };
    await expect(openConnection('user-1', 'alpaca')).rejects.toEqual(FAILED.error);
  });
});

describe('the save of an open connection', () => {
  const RENEWED = { accessToken: 'test-value-2' };

  it('stores renewed credentials sealed, and changes nothing else', async () => {
    const ends = '2027-01-09T12:00:00Z';
    table = [sealedRow({ token_version: 3, refresh_lease_until: '2026-12-26T12:00:20Z', sign_in_ends_at: ends })];
    const { save } = await openConnection('user-1', 'alpaca');
    expect(await save(RENEWED)).toBe(true);
    expect(calls[1]).toMatchObject({ action: 'update', filters: { id: 'row-1', user_id: 'user-1', token_version: 3 } });
    expect(table).toEqual([sealedRow({ credentials: expect.stringMatching(/^v1\./), updated_at: NOW, token_version: 4, sign_in_ends_at: ends })]);
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: RENEWED });
  });

  it('takes back the mark for a new sign-in that another request made meanwhile, because the new credentials work', async () => {
    table = [sealedRow()];
    const [first, second] = [await openConnection('user-1', 'alpaca'), await openConnection('user-1', 'alpaca')];
    await second.signInNeeded();
    expect(await first.save(RENEWED)).toBe(true);
    expect(table[0].needs_sign_in).toBe(false);
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: RENEWED });
  });

  it('does not bring back a connection that was removed meanwhile', async () => {
    table = [sealedRow()];
    const { save } = await openConnection('user-1', 'alpaca');
    await deleteConnection('user-1', 'alpaca');
    expect(await save(RENEWED)).toBe(false);
    expect(table).toEqual([]);
  });

  it('does not write over credentials that another request has renewed meanwhile', async () => {
    table = [sealedRow()];
    const [first, second] = [await openConnection('user-1', 'alpaca'), await openConnection('user-1', 'alpaca')];
    expect(await first.save(RENEWED)).toBe(true);
    expect(await second.save({ accessToken: 'test-value-3' })).toBe(false);
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: RENEWED });
  });

  it('does not write over a connection that was made meanwhile', async () => {
    table = [sealedRow()];
    const { save } = await openConnection('user-1', 'alpaca');
    await saveConnection('user-1', 'alpaca', { credentials: { accessToken: 'another account' }, isPaper: false, label: 'Another account' });
    await save(RENEWED);
    expect(await opened('user-1', 'alpaca')).toEqual({
      broker: 'alpaca', isPaper: false, label: 'Another account', credentials: { accessToken: 'another account' },
    });
  });

  it('reports a failure, because the old credentials may no longer work', async () => {
    table = [sealedRow()];
    const { save } = await openConnection('user-1', 'alpaca');
    failure = { update: FAILED };
    await expect(save(RENEWED)).rejects.toEqual(FAILED.error);
  });
});

describe('the signInNeeded of an open connection', () => {
  it('marks this connection only', async () => {
    const others = () => [sealedRow({ id: 'row-2', broker: 'moomoo', credentials: 'v1.a.b.c' }), sealedRow({ id: 'row-3', user_id: 'user-2', credentials: 'v1.a.b.c' })];
    table = [sealedRow(), ...others()];
    const { signInNeeded } = await openConnection('user-1', 'alpaca');
    await signInNeeded();
    expect(table).toEqual([sealedRow({ credentials: table[0].credentials, needs_sign_in: true, updated_at: NOW }), ...others()]);
  });

  it('does not mark a connection that was made meanwhile', async () => {
    table = [sealedRow()];
    const { signInNeeded } = await openConnection('user-1', 'alpaca');
    await saveConnection('user-1', 'alpaca', { credentials: { accessToken: 'another account' }, isPaper: false, label: 'Another account' });
    await signInNeeded();
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: { accessToken: 'another account' } });
  });

  it('does not mark a connection whose credentials were renewed meanwhile', async () => {
    table = [sealedRow()];
    const { signInNeeded } = await openConnection('user-1', 'alpaca');
    await (await openConnection('user-1', 'alpaca')).save({ accessToken: 'test-value-2' });
    await signInNeeded();
    expect(table[0]).toMatchObject({ needs_sign_in: false, token_version: 1 });
  });

  // It runs while the reader is being told to connect again, which must not turn into another message.
  it('fails quietly', async () => {
    oldDatabase();
    const { signInNeeded } = await openConnection('user-1', 'alpaca');
    console.warn.mockClear();
    await signInNeeded();
    failure = { update: FAILED };
    await signInNeeded();
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});

describe('listConnections', () => {
  it('tells what is connected and nothing that opens it', async () => {
    table = [
      plainRow(),
      sealedRow({ id: 'row-2', broker: 'snaptrade', is_paper: false, label: 'Mine', credentials: seal(KEYS, 'user-1:snaptrade') }),
      sealedRow({ id: 'row-3', broker: 'moomoo', credentials: seal(KEYS, 'user-1:moomoo'), needs_sign_in: true, sign_in_ends_at: '2026-11-15T09:00:00Z' }),
      sealedRow({ id: 'row-4', broker: 'ibkr', credentials: seal(KEYS, 'user-2:ibkr') }),
      sealedRow({ id: 'row-5', user_id: 'user-2' }),
    ];
    const connectedAt = '2026-11-01T09:00:00Z';
    expect(await listConnections('user-1')).toEqual([
      { broker: 'alpaca', isPaper: true, label: null, connectedAt, needsSignIn: false, signInEnds: null },
      { broker: 'snaptrade', isPaper: false, label: 'Mine', connectedAt, needsSignIn: false, signInEnds: null },
      { broker: 'moomoo', isPaper: true, label: 'Practice account', connectedAt, needsSignIn: true, signInEnds: '2026-11-15T09:00:00Z' },
      { broker: 'ibkr', isPaper: true, label: 'Practice account', connectedAt, needsSignIn: true, signInEnds: null },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ columns: ['broker', 'is_paper', 'created_at', 'key_id', 'label', 'needs_sign_in', 'credentials', 'sign_in_ends_at'], order: 'created_at' });
  });

  it.each([['NO_KEY', undefined], ['NOT_AUTHENTIC', Buffer.alloc(32, 2).toString('base64')]])(
    'asks to connect again when the encryption key is lost or changed, and logs that (%s)', async (step, key) => {
      table = [sealedRow()];
      vi.stubEnv('BROKER_ENCRYPTION_KEY', key);
      expect(await listConnections('user-1')).toEqual([expect.objectContaining({ broker: 'alpaca', needsSignIn: true })]);
      expect(console.warn.mock.calls).toEqual([['Broker error SIGN_IN_AGAIN:', step]]);
    },
  );

  it.each([
    ['neither plain nor sealed credentials', { key_id: null, secret_key: null }, true],
    ['plain keys saved over sealed ones that no longer open', { credentials: 'v1.a.b.c' }, false],
  ])('says the same as opening it does about a row with %s', async (_name, change, needsSignIn) => {
    table = [plainRow(change)];
    expect(await listConnections('user-1')).toEqual([expect.objectContaining({ needsSignIn })]);
    const opening = openConnection('user-1', 'alpaca');
    if (needsSignIn) await expect(opening).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
    else expect((await opening).credentials).toEqual(KEYS);
  });

  it('works on a database without the new columns', async () => {
    oldDatabase();
    expect(await listConnections('user-1'))
      .toEqual([{ broker: 'alpaca', isPaper: true, label: null, connectedAt: '2026-11-01T09:00:00Z', needsSignIn: false, signInEnds: null }]);
    expect(calls.at(-1).columns).toEqual(['broker', 'is_paper', 'created_at', 'key_id']);
  });

  it('is empty only when there is nothing', async () => {
    expect(await listConnections('user-1')).toEqual([]);
    failure = { select: FAILED };
    await expect(listConnections('user-1')).rejects.toEqual(FAILED.error);
  });
});

describe('deleteConnection', () => {
  it('removes this connection only', async () => {
    const mine = (change) => sealedRow({ credentials: 'v1.a.b.c', ...change });
    const others = () => [mine({ id: 'row-2', broker: 'moomoo' }), mine({ id: 'row-3', user_id: 'user-2' })];
    table = [mine(), ...others()];
    await deleteConnection('user-1', 'alpaca');
    expect(table).toEqual(others());
  });

  it('does not report success when it failed', async () => {
    failure = { delete: FAILED };
    await expect(deleteConnection('user-1', 'alpaca')).rejects.toEqual(FAILED.error);
  });
});
