import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { BrokerError } from './errors.js';
import { isSecretBoxReady, seal, unseal } from './secretBox.js';

const connections = () => supabaseAdmin.from('broker_connections');
const contextOf = (userId, broker) => `${userId}:${broker}`;

// The database has not had backend/sql/broker_accounts.sql yet. PostgREST or Postgres notices, depending on the query.
const lacksColumns = (error) => ['PGRST204', '42703'].includes(error?.code);

/** The columns that hold credentials. Sealing always empties the two plain ones, so plain keys are never older than sealed ones. */
const sealedColumns = (userId, broker, credentials) => ({
  credentials: seal(credentials, contextOf(userId, broker)),
  key_id: null,
  secret_key: null,
  updated_at: new Date().toISOString(),
});

function needsSignIn(userId, row) {
  if (row.needs_sign_in) return true;
  if (!row.credentials) return false; // plain keys of an earlier version, which work
  try {
    unseal(row.credentials, contextOf(userId, row.broker));
    return false;
  } catch {
    return true;
  }
}

export async function listConnections(userId) {
  const read = (columns) => connections().select(columns).eq('user_id', userId).order('created_at');
  let { data, error } = await read('broker, is_paper, created_at, label, needs_sign_in, credentials');
  if (lacksColumns(error)) ({ data, error } = await read('broker, is_paper, created_at'));
  if (error) throw error;
  return data.map((row) => ({
    broker: row.broker,
    isPaper: row.is_paper,
    label: row.label ?? null,
    connectedAt: row.created_at,
    needsSignIn: needsSignIn(userId, row),
  }));
}

/** The connection with its credentials, for the server only; null when there is none. */
export async function openConnection(userId, broker) {
  // Every column there is, because an older database has fewer.
  const { data: row, error } = await connections().select('*').eq('user_id', userId).eq('broker', broker).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  if (row.needs_sign_in) throw new BrokerError('SIGN_IN_AGAIN');

  // An update of this very row: a connection that was removed or made again meanwhile stays as it is.
  const store = (credentials) => connections().update(sealedColumns(userId, broker, credentials)).eq('id', row.id).eq('user_id', userId);

  const isPlain = Boolean(row.key_id);
  const credentials = isPlain ? { keyId: row.key_id, secretKey: row.secret_key } : unseal(row.credentials, contextOf(userId, broker));
  if (isPlain && isSecretBoxReady()) {
    const { error: sealError } = await store(credentials).eq('key_id', row.key_id);
    // The next use tries again. Only the code, because the message may repeat the key ID of the filter.
    if (sealError) console.warn('Plain broker keys could not be sealed:', sealError.code);
  }

  return {
    broker,
    isPaper: row.is_paper,
    label: row.label ?? null,
    credentials,
    async save(renewed) {
      const { error: saveError } = await store(renewed);
      if (saveError) throw saveError;
    },
  };
}

/** Replaces the connection there was. The new id keeps a request that still uses the old one from writing over it. */
export async function saveConnection(userId, broker, { credentials, isPaper, label = null }) {
  const sealed = sealedColumns(userId, broker, credentials);
  const { error } = await connections().upsert(
    { id: randomUUID(), user_id: userId, broker, is_paper: isPaper, label, needs_sign_in: false, created_at: sealed.updated_at, ...sealed },
    { onConflict: 'user_id,broker' },
  );
  if (lacksColumns(error)) throw new BrokerError('NOT_SET_UP');
  if (error) throw error;
}

/** Never fails: the reader is already being told to connect again. */
export async function markSignInNeeded(userId, broker) {
  const { error } = await connections()
    .update({ needs_sign_in: true, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('broker', broker);
  if (error) console.warn('A broker connection could not be marked for a new sign-in:', error.message);
}

export async function deleteConnection(userId, broker) {
  const { error } = await connections().delete().eq('user_id', userId).eq('broker', broker);
  if (error) throw error;
}
