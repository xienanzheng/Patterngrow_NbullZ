import { createHash, randomBytes } from 'node:crypto';
import { supabaseAdmin } from '../utils/supabaseClient.js';
import { mayUseRealAccounts } from './access.js';
import { openConnection, saveConnection } from './connections.js';
import { BrokerError, checkStored, cleanText, logCause } from './errors.js';
import { adapterFor, requireRealAccounts } from './index.js'; // which imports this file too, so neither may use the other while it loads
import { number } from './numbers.js';
import { isSecretBoxReady, seal, unseal } from './secretBox.js';
import { isText } from './shared.js';

// Signing in at a broker: OAuth with PKCE. Where a broker differs is in the `oauth` of its adapter.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const START_LIFE = 10 * MINUTE;
const ANSWER_WAIT = 10 * SECOND;
const LEASE = 30 * SECOND; // longer than ANSWER_WAIT, so nobody else renews while an answer may still come
const LEASE_WAIT = 10 * SECOND;

const states = () => supabaseAdmin.from('broker_oauth_states');
const clients = () => supabaseAdmin.from('broker_oauth_clients');
const random = () => randomBytes(32).toString('base64url');
const sha256 = (text) => createHash('sha256').update(text).digest('base64url');
const callbackOf = (origin) => `${origin}/api/broker/callback`;
const stateContext = (hash) => `oauth-state:${hash}`;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** `code` is for the log. The reader only learns that it did not work. */
const stopped = (code) => new BrokerError('REFUSED', undefined, { cause: { code } });

/** Sends a form, or JSON to register. Whatever is not a clear answer is UNREACHABLE, and nothing that was sent is in the error. */
async function ask(url, body) {
  const isForm = body instanceof URLSearchParams;
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': isForm ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
      body: isForm ? body.toString() : JSON.stringify(body),
      redirect: 'error', // following one would send the code or the tokens on
      signal: AbortSignal.timeout(ANSWER_WAIT),
    });
  } catch ({ name }) {
    throw new BrokerError('UNREACHABLE', undefined, { cause: { name } });
  }
  const answer = await response.json().catch(() => null);
  const cause = { code: `HTTP ${response.status}, code ${cleanText(answer?.error) || 'none'}` };
  if (answer?.error === 'invalid_grant') throw new BrokerError('SIGN_IN_AGAIN', undefined, { cause });
  if (response.status === 429) throw new BrokerError('RATE_LIMITED', undefined, { cause });
  if (!response.ok || answer?.error) throw new BrokerError('UNREACHABLE', undefined, { cause });
  return answer;
}

/** This site's own ID at a broker, for one address to come back to. The first time, or with a new encryption key, it registers itself. */
async function clientIdAt({ id: broker, oauth }, redirectUri) {
  const context = `oauth-client:${broker}:${redirectUri}`;
  const read = async () => {
    const { data, error } = await clients().select('sealed').eq('broker', broker).eq('redirect_uri', redirectUri).maybeSingle();
    checkStored(error);
    return data;
  };
  const old = await read();
  try {
    if (old) return unseal(old.sealed, context).client_id;
  } catch (error) {
    logCause(error);
  }
  const client = await ask(oauth.registerUrl, { ...oauth.registration, redirect_uris: [redirectUri] });
  if (!isText(client?.client_id)) throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'NO_CLIENT_ID' } });
  // All of the answer, because it may hold what is needed to change or remove the registration later.
  const { error } = await clients().upsert(
    { broker, redirect_uri: redirectUri, sealed: seal(client, context) },
    { onConflict: 'broker,redirect_uri', ignoreDuplicates: !old },
  );
  checkStored(error);
  return unseal((await read()).sealed, context).client_id; // of two requests at the same moment, that of the first
}

/** The broker's page for this reader, and the value of the cookie without which nobody can finish what starts here. */
export async function startSignIn(user, adapter, origin) {
  const { id: broker, name, oauth } = adapter;
  requireRealAccounts(user.id);
  if (!oauth) throw new BrokerError('NOT_FOUND', `${name} is not connected by signing in there.`);
  if (!isSecretBoxReady()) throw new BrokerError('NOT_SET_UP');
  const { error: oldError } = await states().delete().eq('user_id', user.id).lt('expires_at', new Date().toISOString());
  if (oldError) console.warn('Expired sign-ins could not be removed:', oldError.message); // which does no harm to this one
  const redirectUri = callbackOf(origin);
  const clientId = await clientIdAt(adapter, redirectUri);
  const [state, verifier, cookie] = [random(), random(), random()];
  const stateHash = sha256(state);
  const { error } = await states().insert({
    state_hash: stateHash,
    user_id: user.id,
    broker,
    sealed: seal({ userId: user.id, broker, redirectUri, clientId, verifier, cookieHash: sha256(cookie) }, stateContext(stateHash)),
    expires_at: new Date(Date.now() + START_LIFE).toISOString(),
  });
  checkStored(error);
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: sha256(verifier),
    code_challenge_method: 'S256',
    state,
    scope: oauth.scope,
    ...oauth.extra,
  });
  return { url: `${oauth.authorizeUrl}?${query}`, cookie };
}

/** What startSignIn stored. It is removed in the same step, so a state works once. */
async function takeStart(state) {
  if (!isText(state)) throw stopped('NO_STATE');
  const stateHash = sha256(state);
  const { data, error } = await states().delete().eq('state_hash', stateHash).select('sealed, expires_at');
  checkStored(error);
  const [start] = data;
  if (!start) throw stopped('UNKNOWN_STATE');
  if (!(Date.parse(start.expires_at) > Date.now())) throw stopped('OLD_STATE');
  return unseal(start.sealed, stateContext(stateHash));
}

/** The credentials to store from an answer with tokens. `before` has what an answer may leave out. */
function toCredentials(answer, before) {
  const { access_token: accessToken, refresh_token: newRefreshToken, expires_in: seconds, scope } = answer ?? {};
  const refreshToken = newRefreshToken || before.refreshToken;
  if (!isText(accessToken) || !isText(refreshToken) || !(number(seconds) > 0)) {
    throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'NO_TOKENS' } });
  }
  return { ...before, accessToken, refreshToken, expiresAt: Date.now() + seconds * SECOND, scope: scope ?? before.scope };
}

/** Never fails: this site forgets the tokens in any case. */
export async function revoke({ revokeUrl }, { refreshToken, clientId }) {
  try {
    await ask(revokeUrl, new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }));
  } catch (error) {
    logCause(error);
  }
}

/** Stops when the grant lacks what the adapter needs, or has what it refuses. `asked` is what it was asked for, or had before. */
async function requireGrant({ name, oauth }, { scope: stated }, asked, credentials) {
  const granted = oauth.granted(stated, asked);
  if (granted.ok) return;
  console.warn(`The sign-in at ${name} was not kept:`, granted.problem);
  if (granted.revoke) await revoke(oauth, credentials);
  throw new BrokerError('SIGN_IN_AGAIN');
}

/** Exchanges the code for tokens and keeps them, when the reader granted what the adapter needs and nothing it refuses. */
async function connect(adapter, { userId, redirectUri, clientId, verifier }, code) {
  const { oauth } = adapter;
  const answer = await ask(oauth.tokenUrl, new URLSearchParams({
    grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier, ...oauth.extra,
  }));
  const credentials = toCredentials(answer, { clientId, scope: oauth.scope }); // no scope in the answer means the one asked for
  await requireGrant(adapter, answer, oauth.scope, credentials);
  let checked;
  try {
    checked = await oauth.check?.(credentials);
  } catch (error) {
    await revoke(oauth, credentials);
    throw error;
  }
  const signInEnds = oauth.daysUntilSignIn && new Date(Date.now() + oauth.daysUntilSignIn * DAY).toISOString();
  await saveConnection(userId, adapter.id, { credentials: { ...credentials, ...checked }, isPaper: false, signInEnds });
}

/** Handles the reader's way back from the broker. Never throws, because a browser is waiting. `broker` is null for a state nobody knows. */
export async function finishSignIn({ query, cookie, origin }) {
  let broker = null;
  try {
    const start = await takeStart(query.state);
    const adapter = adapterFor(start.broker);
    broker = adapter.id;
    if (!cookie || sha256(cookie) !== start.cookieHash) throw stopped('OTHER_BROWSER');
    if (callbackOf(origin) !== start.redirectUri) throw stopped('OTHER_ADDRESS');
    const { issuer } = adapter.oauth;
    if (issuer && query.iss === undefined) console.warn(`${adapter.name} did not say in its answer who it is (no iss).`);
    else if (issuer && query.iss !== issuer) throw stopped('OTHER_ISSUER');
    if (query.error === 'access_denied') return { broker, result: 'cancelled' };
    if (query.error || !isText(query.code)) throw stopped('NO_CODE');
    if (!mayUseRealAccounts(start.userId)) throw stopped('NOT_LISTED');
    await connect(adapter, start, query.code);
    return { broker, result: 'ok' };
  } catch (error) {
    logCause(error);
    // Without the message, which may repeat what was stored.
    if (!(error instanceof BrokerError)) console.error('Signing in at a broker failed:', error?.code ?? error?.name);
    return { broker, result: error.cause?.code === 'OTHER_MODE' ? 'mode' : 'failed' };
  }
}

async function renew(adapter, { credentials, signInNeeded, releaseLease }) {
  try {
    const { oauth } = adapter;
    const { refreshToken, clientId } = credentials;
    const answer = await ask(oauth.tokenUrl, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, ...oauth.extra }));
    const renewed = toCredentials(answer, credentials);
    await requireGrant(adapter, answer, credentials.scope, renewed);
    return renewed;
  } catch (error) {
    await (error.code === 'SIGN_IN_AGAIN' ? signInNeeded() : releaseLease());
    throw error;
  }
}

/** Tried three times, because the broker may not take the old tokens again. */
async function saveRenewed({ save, releaseLease }, renewed) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await save(renewed);
    } catch (error) {
      if (attempt === 3) {
        await releaseLease();
        throw error;
      }
      await pause(SECOND / 4);
    }
  }
}

/**
 * An access token that is good for over 60 seconds, or null without a connection. One request renews an old one, and the
 * others wait for it, because a broker may take each refresh token once. `refused` is a token that the broker does not take
 * any more, however long it was good for.
 */
export async function freshToken(userId, adapter, refused) {
  const giveUpAt = Date.now() + LEASE_WAIT;
  for (;;) {
    const connection = await openConnection(userId, adapter.id);
    if (!connection) return null;
    const { accessToken, expiresAt } = connection.credentials;
    if (accessToken !== refused && expiresAt - Date.now() > MINUTE) return accessToken;
    if (await connection.takeLease(LEASE)) {
      const renewed = await renew(adapter, connection);
      if (await saveRenewed(connection, renewed)) return renewed.accessToken;
      // Else the connection was removed or made again meanwhile, or an earlier try has saved it and only the answer was lost.
    } else {
      if (Date.now() > giveUpAt) throw new BrokerError('UNREACHABLE', undefined, { cause: { code: 'LEASE_TAKEN' } });
      await pause(SECOND / 4);
    }
  }
}

/** Takes this site's access back at the broker, where it has an address for that. Never fails, so the connection can be removed after it. */
export async function revokeAccess(userId, { id, oauth }) {
  if (!oauth?.revokeUrl) return;
  try {
    const connection = await openConnection(userId, id);
    if (connection) await revoke(oauth, connection.credentials);
  } catch (error) {
    logCause(error);
  }
}
