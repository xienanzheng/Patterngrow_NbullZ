import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { TEST_SERVER } from './address.js';
import { BrokerError, logCause } from './errors.js';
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
  if (row.key_id) return false; // plain keys of an earlier version, which work
  try {
    unseal(row.credentials, contextOf(userId, row.broker));
    return false;
  } catch (error) {
    logCause(error);
    return true;
  }
}

export async function listConnections(userId) {
  const read = (columns) => connections().select(columns).eq('user_id', userId).order('created_at');
  let { data, error } = await read('broker, is_paper, created_at, key_id, label, needs_sign_in, credentials, sign_in_ends_at');
  if (lacksColumns(error)) ({ data, error } = await read('broker, is_paper, created_at, key_id'));
  if (error) throw error;
  return data.map((row) => ({
    broker: row.broker,
    isPaper: row.is_paper,
    label: row.label ?? null,
    connectedAt: row.created_at,
    needsSignIn: needsSignIn(userId, row),
    signInEnds: row.sign_in_ends_at ?? null,
  }));
}

/** The connection with its credentials, for the server only; null when there is none. */
export async function openConnection(userId, broker) {
  // Every column there is, because an older database has fewer.
  const { data: row, error } = await connections().select('*').eq('user_id', userId).eq('broker', broker).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  if (row.needs_sign_in) throw new BrokerError('SIGN_IN_AGAIN');

  // Only this very row with these credentials: a connection that was removed, made again or renewed meanwhile stays as it is.
  const update = (values) => connections().update(values).eq('id', row.id).eq('user_id', userId).eq('token_version', row.token_version);

  const isPlain = Boolean(row.key_id);
  const credentials = isPlain ? { keyId: row.key_id, secretKey: row.secret_key } : unseal(row.credentials, contextOf(userId, broker));
  // Keys of an earlier version are for the real broker. A practice run may share the database of the live site, where they still work.
  const isLeftAlone = isPlain && TEST_SERVER !== null;
  if (isPlain && !isLeftAlone && isSecretBoxReady()) {
    // Filters travel in the address, which others may log, so this one does not name the keys.
    const { error: sealError, status } = await update(sealedColumns(userId, broker, credentials)).not('key_id', 'is', null);
    if (sealError) console.warn('Plain broker keys could not be sealed:', status || 'no answer'); // the next use tries again
  }

  return {
    broker,
    isPaper: row.is_paper,
    label: row.label ?? null,
    credentials,
    /** False when nothing was saved, because the connection is not the one that was opened any more. */
    async save(renewed) {
      const values = {
        ...sealedColumns(userId, broker, renewed),
        needs_sign_in: false, // another request may have marked it while the old credentials were being renewed
        token_version: row.token_version + 1,
        refresh_lease_until: null,
      };
      const { data, error: saveError } = await update(values).select('id');
      if (saveError) throw saveError;
      return data.length > 0;
    },
    /** Lets this request alone renew the credentials, for `ms`. False when another one does, or has done it already. */
    async takeLease(ms) {
      const [now, end] = [0, ms].map((offset) => new Date(Date.now() + offset).toISOString());
      const { data, error: leaseError } = await update({ refresh_lease_until: end })
        .or(`refresh_lease_until.is.null,refresh_lease_until.lt.${now}`)
        .select('id');
      if (leaseError) throw leaseError;
      return data.length > 0;
    },
    /** Never fails: the lease also ends by itself. */
    async releaseLease() {
      const { error: releaseError } = await update({ refresh_lease_until: null });
      if (releaseError) console.warn('The lease on a broker connection could not be released:', releaseError.message);
    },
    /** Never fails: the reader is already being told to connect again. */
    async signInNeeded() {
      if (isLeftAlone) return;
      const { error: markError } = await update({ needs_sign_in: true, updated_at: new Date().toISOString() });
      if (markError) console.warn('A broker connection could not be marked for a new sign-in:', markError.message);
    },
  };
}

/** Replaces the connection there was. The new id keeps a request that still uses the old one from writing over it. */
export async function saveConnection(userId, broker, { credentials, isPaper, label = null, signInEnds = null }) {
  const sealed = sealedColumns(userId, broker, credentials);
  const { error } = await connections().upsert(
    {
      id: randomUUID(),
      user_id: userId,
      broker,
      is_paper: isPaper,
      label,
      needs_sign_in: false,
      created_at: sealed.updated_at,
      ...sealed,
      token_version: 0,
      refresh_lease_until: null,
      sign_in_ends_at: signInEnds,
    },
    { onConflict: 'user_id,broker' },
  );
  if (lacksColumns(error)) throw new BrokerError('NOT_SET_UP');
  if (error) throw error;
}

export async function deleteConnection(userId, broker) {
  const { error } = await connections().delete().eq('user_id', userId).eq('broker', broker);
  if (error) throw error;
}
