import { createHmac } from 'node:crypto';
import { brokerAddress } from './address.js';
import { BrokerError, cleanText } from './errors.js';

const API = brokerAddress('https://api.snaptrade.com');
const WAIT_MS = 20_000; // SnapTrade asks the brokerage and waits for it

const sortKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
};

const sign = (consumerKey, path, query, body) => createHmac('sha256', consumerKey)
  .update(JSON.stringify(sortKeys({ content: body ?? null, path, query })))
  .digest('base64');

/** What an answer that is no success means. The names in it differ by endpoint. */
function toError(status, answer, placing) {
  const { detail, default_detail: defaultDetail, error, code, default_code: defaultCode } = answer ?? {};
  const reason = detail ?? defaultDetail ?? error;
  const cause = { status, code: `HTTP ${status}, code ${cleanText(String(code ?? defaultCode ?? '')) || 'none'}` };
  if (status === 401) return new BrokerError('SIGN_IN_AGAIN', undefined, { cause });
  if (status === 429) return new BrokerError('RATE_LIMITED', undefined, { cause });
  // Each order has a new ID, so when SnapTrade knows it already, this very order has arrived before.
  const hasArrived = placing && (status === 409 || /client_order_id/.test(reason));
  // 501 is for what the brokerage does not offer. That is a no to reading, but says too little about an order.
  const isNo = (status >= 400 && status < 500 && !hasArrived) || (status === 501 && !placing);
  if (isNo) return new BrokerError('REFUSED', cleanText(reason), { cause });
  return new BrokerError(placing ? 'UNKNOWN_OUTCOME' : 'UNREACHABLE', undefined, { cause });
}

/**
 * Requests with a personal key of SnapTrade, each sent once. `placing` is for the one that places an order,
 * which may have gone through when there is no clear answer.
 */
export const snaptradeClient = ({ clientId, consumerKey }) => ({
  async request(method, path, { query, body, placing = false } = {}) {
    const unclear = placing ? 'UNKNOWN_OUTCOME' : 'UNREACHABLE';
    // Signed exactly as it is sent.
    const fullQuery = new URLSearchParams({ clientId, timestamp: Math.floor(Date.now() / 1000), ...query }).toString();
    let response;
    try {
      response = await fetch(`${API}${path}?${fullQuery}`, {
        method,
        headers: { Signature: sign(consumerKey, path, fullQuery, body), ...(body && { 'Content-Type': 'application/json' }) },
        body: JSON.stringify(body),
        redirect: 'error', // following one would send an order a second time
        signal: AbortSignal.timeout(WAIT_MS),
      });
    } catch ({ name }) {
      throw new BrokerError(unclear, undefined, { cause: { name } }); // only the name, because the message may hold the address
    }
    const answer = await response.json().catch(() => null);
    if (!response.ok) throw toError(response.status, answer, placing);
    if (answer === null || typeof answer !== 'object') {
      const { status } = response;
      throw new BrokerError(unclear, undefined, { cause: { status, code: `HTTP ${status}, unreadable` } });
    }
    return answer;
  },
});
