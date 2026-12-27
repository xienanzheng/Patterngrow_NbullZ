import { mayUseRealAccounts } from './access.js';
import alpaca from './alpaca.js';
import { openConnection } from './connections.js';
import { BrokerError } from './errors.js';
import snaptrade from './snaptrade.js';

export const adapters = [alpaca, snaptrade];

export function adapterFor(id) {
  const adapter = adapters.find((one) => one.id === id);
  if (!adapter) throw new BrokerError('NOT_FOUND', 'This site does not connect to that broker.');
  return adapter;
}

/** Stops everybody who is not listed in BROKER_OWNER_IDS. */
export function requireRealAccounts(userId) {
  if (!mayUseRealAccounts(userId)) throw new BrokerError('REFUSED', 'Your sign-in can only use practice accounts on this site.');
}

/** This user's connection to a broker. `ask('listPositions', accountId)` calls that method of the adapter with it. */
export async function openBroker(userId, id) {
  const adapter = adapterFor(id);
  const connection = await openConnection(userId, id);
  if (!connection) throw new BrokerError('NOT_FOUND', `${adapter.name} is not connected.`);
  const { credentials, isPaper, save, signInNeeded } = connection;
  if (!isPaper) requireRealAccounts(userId);
  return {
    isPaper,
    async ask(method, ...args) {
      try {
        return await adapter[method]({ credentials, isPaper, save }, ...args);
      } catch (error) {
        if (error instanceof BrokerError && error.code === 'SIGN_IN_AGAIN') await signInNeeded();
        throw error;
      }
    },
  };
}
