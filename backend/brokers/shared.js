import { BrokerError } from './errors.js';
import { oldPriceProblem } from './orderRules.js';

// What the brokers have in common where the reader signs in: moomoo and Interactive Brokers.

export const isText = (value) => typeof value === 'string' && value !== '';
export const has = (scope, right) => scope.split(' ').includes(right);

/** Stops a market order at a price from `since`, which is null for a price of now. */
export function refuseOldPrice(symbol, since) {
  if (since) throw new BrokerError('REFUSED', oldPriceProblem(symbol, since));
}

/** The address of a broker's own page, or null when it is not at one of its `hosts`. */
export function ownPage(address, hosts) {
  const { protocol, hostname, href } = URL.parse(address) ?? {};
  return protocol === 'https:' && hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)) ? href : null;
}
