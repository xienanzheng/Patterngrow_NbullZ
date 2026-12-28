import { mayUseRealAccounts } from './access.js';
import alpaca from './alpaca.js';
import { openConnection } from './connections.js';
import { BrokerError } from './errors.js';
import ibkr from './ibkr.js';
import moomoo from './moomoo.js';
import { freshToken, revoke } from './oauth.js';
import snaptrade from './snaptrade.js';

export const adapters = [alpaca, snaptrade, moomoo, ibkr];

/** What changes something at a broker. It is never asked twice. */
const CHANGES = ['place', 'answer', 'cancel'];

export function adapterFor(id) {
  const adapter = adapters.find((one) => one.id === id);
  if (!adapter) throw new BrokerError('NOT_FOUND', 'This site does not connect to that broker.');
  return adapter;
}

/** Stops everybody who is not listed in BROKER_OWNER_IDS. */
export function requireRealAccounts(userId) {
  if (!mayUseRealAccounts(userId)) throw new BrokerError('REFUSED', 'Your sign-in can only use practice accounts on this site.');
}

/** The stored connection. Where the reader signed in at the broker, first with a new token when `refused` or none is left. */
async function open(userId, adapter, refused) {
  if (adapter.oauth) {
    requireRealAccounts(userId);
    await freshToken(userId, adapter, refused);
  }
  const connection = await openConnection(userId, adapter.id);
  if (!connection) throw new BrokerError('NOT_FOUND', `${adapter.name} is not connected.`);
  if (!connection.isPaper) requireRealAccounts(userId);
  return connection;
}

/**
 * This user's connection to a broker. `ask('listPositions', accountId)` calls that method of the adapter with it.
 * A token is good for over a minute when this gives the connection, which is as long as a confirmed order may take to go out.
 */
export async function openBroker(userId, id) {
  const adapter = adapterFor(id);
  let connection = await open(userId, adapter);
  return {
    isPaper: connection.isPaper,
    async ask(method, ...args) {
      for (let isRenewed = false; ; isRenewed = true) {
        const { credentials, isPaper, save, signInNeeded } = connection;
        try {
          return await adapter[method]({ credentials, isPaper, save }, ...args);
        } catch (error) {
          if (!(error instanceof BrokerError) || error.code !== 'SIGN_IN_AGAIN') throw error;
          const isOtherMode = error.cause?.code === 'OTHER_MODE'; // which no new token changes
          if (isOtherMode) await revoke(adapter.oauth, credentials);
          if (isOtherMode || !adapter.oauth || isRenewed) {
            await signInNeeded();
            throw error;
          }
          if (CHANGES.includes(method)) {
            // The connection is not marked. The next read renews the token, or finds that the reader has to connect again.
            const done = method === 'cancel' ? 'cancelled' : 'sent';
            throw new BrokerError('SIGN_IN_AGAIN', `${adapter.name} did not accept the sign-in just now, so nothing was ${done}. Please try again.`, { cause: error.cause });
          }
        }
        // The broker does not take the token any more, which a new one may solve.
        connection = await open(userId, adapter, credentials.accessToken);
      }
    },
  };
}
