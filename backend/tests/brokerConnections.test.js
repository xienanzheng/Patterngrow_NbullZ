import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteConnection, listConnections, markSignInNeeded, openConnection, saveConnection } from '../brokers/connections.js';
import { seal, unseal } from '../brokers/secretBox.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const NEW_COLUMNS = ['credentials', 'label', 'needs_sign_in', 'updated_at'];
const KEYS = { keyId: 'test-id', secretKey: 'test-value' };
const NOW = '2026-12-26T12:00:00.000Z';

let table; // the rows of broker_connections
let calls; // what was asked of the database
let missing; // columns this database does not have yet
let failure; // { action: error } for a database that fails

/** The part of the Supabase client that connections.js uses, over the rows in `table`. */
function run(call) {
  const { action, columns = [], values = {}, filters } = call;
  if (failure[action]) return { data: null, error: failure[action] };
  const unknown = [...columns, ...Object.keys(values)].find((column) => missing.includes(column));
  if (unknown) return { data: null, error: { code: action === 'select' ? '42703' : 'PGRST204', message: `no column ${unknown}` } };
  const found = table.filter((row) => Object.entries(filters).every(([column, value]) => row[column] === value));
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
    order: (column) => Object.assign(call, { order: column }) && query,
    maybeSingle: () => Object.assign(call, { single: true }) && query,
    then: (resolve, reject) => Promise.resolve().then(() => run(call)).then(resolve, reject),
  };
  return query;
}

const plainRow = (change = {}) => ({
  id: 'row-1', user_id: 'user-1', broker: 'alpaca', key_id: KEYS.keyId, secret_key: KEYS.secretKey, is_paper: true, created_at: '2026-11-01T09:00:00Z',
  credentials: null, label: null, needs_sign_in: false, updated_at: null, ...change,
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
  const { save, ...connection } = await openConnection(...args);
  expect(save).toBeTypeOf('function');
  return connection;
};
const withCode = (code) => expect.objectContaining({ code });

beforeEach(() => {
  [table, calls, missing, failure] = [[], [], [], {}];
  vi.stubEnv('BROKER_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
  vi.spyOn(supabaseAdmin, 'from').mockImplementation(from);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  // Whatever happened, no credential was logged, and no query was for everybody's rows.
  expect(JSON.stringify(console.warn.mock.calls)).not.toMatch(/test-id|test-value|v1\./);
  for (const { name, action, filters, values } of calls) {
    expect(name).toBe('broker_connections');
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
    }]);
    expect(unseal(table[0].credentials, 'user-1:alpaca')).toEqual(KEYS);
    expect(() => unseal(table[0].credentials, 'user-2:alpaca')).toThrow(withCode('SIGN_IN_AGAIN'));
  });

  it('replaces everything of the connection before it', async () => {
    table = [plainRow({ label: 'Old account', needs_sign_in: true })];
    await saveConnection('user-1', 'alpaca', { credentials: { keyId: 'new' }, isPaper: false });
    expect(table).toEqual([expect.objectContaining({
      key_id: null, secret_key: null, label: null, is_paper: false, needs_sign_in: false, created_at: NOW,
    })]);
    expect(unseal(table[0].credentials, 'user-1:alpaca')).toEqual({ keyId: 'new' });
  });

  it('says that it is not set up without a key, before it asks the database', async () => {
    vi.stubEnv('BROKER_ENCRYPTION_KEY', '');
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toThrow(withCode('NOT_SET_UP'));
    expect(calls).toEqual([]);
  });

  it.each(['PGRST204', '42703'])('says that it is not set up on a database without the new columns (%s)', async (code) => {
    failure = { upsert: { code, message: "Could not find the 'credentials' column" } };
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toThrow(withCode('NOT_SET_UP'));
  });

  it('does not hide another failure', async () => {
    failure = { upsert: { code: 'XX000', message: 'database unavailable' } };
    await expect(saveConnection('user-1', 'alpaca', { credentials: KEYS, isPaper: true, label: null })).rejects.toEqual(failure.upsert);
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
    expect(calls[1]).toMatchObject({ action: 'update', filters: { id: 'row-1', user_id: 'user-1', key_id: 'test-id' } });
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

  it('opens plain-text keys that could not be sealed', async () => {
    table = [plainRow()];
    failure = { update: { code: 'XX000', message: 'failed at key_id=eq.test-id' } };
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: KEYS });
    expect(table).toEqual([plainRow()]);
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
    ['the broker asked for a new sign-in', () => markSignInNeeded('user-1', 'alpaca')],
  ])('asks for a new sign-in when %s', async (_name, change) => {
    table = [sealedRow()];
    await change();
    await expect(openConnection('user-1', 'alpaca')).rejects.toThrow(withCode('SIGN_IN_AGAIN'));
  });

  it('does not hide a database failure as a missing connection', async () => {
    failure = { select: { code: 'XX000', message: 'database unavailable' } };
    await expect(openConnection('user-1', 'alpaca')).rejects.toEqual(failure.select);
  });
});

describe('the save of an open connection', () => {
  const RENEWED = { accessToken: 'test-value-2' };

  it('stores renewed credentials sealed, and changes nothing else', async () => {
    table = [sealedRow()];
    const { save } = await openConnection('user-1', 'alpaca');
    await save(RENEWED);
    expect(calls[1]).toMatchObject({ action: 'update', filters: { id: 'row-1', user_id: 'user-1' } });
    expect(table).toEqual([sealedRow({ credentials: expect.stringMatching(/^v1\./), updated_at: NOW })]);
    expect(await opened('user-1', 'alpaca')).toMatchObject({ credentials: RENEWED });
  });

  it('does not bring back a connection that was removed meanwhile', async () => {
    table = [sealedRow()];
    const { save } = await openConnection('user-1', 'alpaca');
    await deleteConnection('user-1', 'alpaca');
    await save(RENEWED);
    expect(table).toEqual([]);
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
    failure = { update: { code: 'XX000', message: 'database unavailable' } };
    await expect(save(RENEWED)).rejects.toEqual(failure.update);
  });
});

describe('listConnections', () => {
  it('tells what is connected and nothing that opens it', async () => {
    table = [
      plainRow(),
      sealedRow({ id: 'row-2', broker: 'snaptrade', is_paper: false, label: 'Mine', credentials: seal(KEYS, 'user-1:snaptrade') }),
      sealedRow({ id: 'row-3', broker: 'moomoo', credentials: seal(KEYS, 'user-1:moomoo'), needs_sign_in: true }),
      sealedRow({ id: 'row-4', broker: 'ibkr', credentials: seal(KEYS, 'user-2:ibkr') }),
      sealedRow({ id: 'row-5', user_id: 'user-2' }),
    ];
    const connectedAt = '2026-11-01T09:00:00Z';
    expect(await listConnections('user-1')).toEqual([
      { broker: 'alpaca', isPaper: true, label: null, connectedAt, needsSignIn: false },
      { broker: 'snaptrade', isPaper: false, label: 'Mine', connectedAt, needsSignIn: false },
      { broker: 'moomoo', isPaper: true, label: 'Practice account', connectedAt, needsSignIn: true },
      { broker: 'ibkr', isPaper: true, label: 'Practice account', connectedAt, needsSignIn: true },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ columns: ['broker', 'is_paper', 'created_at', 'label', 'needs_sign_in', 'credentials'], order: 'created_at' });
  });

  it.each([undefined, Buffer.alloc(32, 2).toString('base64')])('asks to connect again when the encryption key is lost or changed', async (key) => {
    table = [sealedRow()];
    vi.stubEnv('BROKER_ENCRYPTION_KEY', key);
    expect(await listConnections('user-1')).toEqual([expect.objectContaining({ broker: 'alpaca', needsSignIn: true })]);
  });

  it('works on a database without the new columns', async () => {
    oldDatabase();
    expect(await listConnections('user-1'))
      .toEqual([{ broker: 'alpaca', isPaper: true, label: null, connectedAt: '2026-11-01T09:00:00Z', needsSignIn: false }]);
    expect(calls.at(-1).columns).toEqual(['broker', 'is_paper', 'created_at']);
  });

  it('is empty only when there is nothing', async () => {
    expect(await listConnections('user-1')).toEqual([]);
    failure = { select: { code: 'XX000', message: 'database unavailable' } };
    await expect(listConnections('user-1')).rejects.toEqual(failure.select);
  });
});

describe('markSignInNeeded and deleteConnection', () => {
  it('change this connection only', async () => {
    const mine = (change) => sealedRow({ credentials: 'v1.a.b.c', ...change });
    const others = () => [mine({ id: 'row-2', broker: 'moomoo' }), mine({ id: 'row-3', user_id: 'user-2' })];
    table = [mine(), ...others()];
    await markSignInNeeded('user-1', 'alpaca');
    expect(table).toEqual([mine({ needs_sign_in: true, updated_at: NOW }), ...others()]);
    await deleteConnection('user-1', 'alpaca');
    expect(table).toEqual(others());
  });

  // It runs while the reader is being told to connect again, which must not turn into another message.
  it('marking fails quietly', async () => {
    oldDatabase();
    await markSignInNeeded('user-1', 'alpaca');
    failure = { update: { code: 'XX000', message: 'database unavailable' } };
    await markSignInNeeded('user-1', 'alpaca');
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it('removing does not report success when it failed', async () => {
    failure = { delete: { code: 'XX000', message: 'database unavailable' } };
    await expect(deleteConnection('user-1', 'alpaca')).rejects.toEqual(failure.delete);
  });
});
