import { sendServerError } from '../utils/routeErrors.js';

// The HTTP status of each code, and what the reader sees when the broker gave no reason.
const ANSWERS = {
  BAD_REQUEST: [400, 'The request could not be read.'],
  NOT_FOUND: [404, 'This order could not be found.'],
  PREVIEW_EXPIRED: [410, 'This preview has expired, so nothing was sent. Please review the order again.'],
  NOT_SET_UP: [503, 'Broker connections are not set up on this site yet.'],
  SIGN_IN_AGAIN: [409, 'The saved sign-in for this broker no longer works. Please connect it again.'],
  REFUSED: [422, 'The broker refused this and gave no reason.'],
  NOT_TRADABLE: [422, 'This cannot be traded through this broker.'],
  UNKNOWN_OUTCOME: [502, "The broker did not confirm this order. It may have been placed, so check the broker's own app."],
  UNREACHABLE: [502, 'The broker could not be reached. Please try again.'],
  RATE_LIMITED: [429, 'The broker is getting too many requests. Please try again shortly.'],
};

/** A failure the reader is told about. `message` is shown to them, so it never holds a credential; `cause` stays on the server. */
export class BrokerError extends Error {
  constructor(code, message, { cause } = {}) {
    super(message || ANSWERS[code][1], { cause });
    this.code = code;
  }
}

/** Throws what went wrong with a request to the database, if anything did. */
export function checkStored(error) {
  // The database has not had backend/sql/broker_accounts.sql yet.
  if (['PGRST205', '42P01'].includes(error?.code)) throw new BrokerError('NOT_SET_UP');
  if (error) throw error;
}

/** Logs what is behind a BrokerError, if anything is. Never the message of the cause, which may repeat what was sent. */
export function logCause(error) {
  if (!(error instanceof BrokerError) || !error.cause) return;
  const { code, name } = error.cause;
  console.warn(`Broker error ${error.code}:`, typeof code === 'string' ? code : name);
}

export function sendBrokerError(res, error) {
  if (!(error instanceof BrokerError)) return sendServerError(res, error);
  logCause(error);
  return res.status(ANSWERS[error.code][0]).json({ error: error.message, code: error.code });
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
// What is an address in the words of a broker. Each of these patterns, and the next one, only matches from the start of a word.
// Else a long text is read again from each character.
const ADDRESSES = [
  // user:password@broker.com
  /(?<!\S)[^\s:@]+:[^\s@]+@[a-z][\w-]*[.:]\w\S*/gi,
  // Any/path?with=a value
  /(?<!\S)[^\s/?]+\/[^\s?]*\?[^\s=]*=\S*/g,
  // app.broker.com, or broker.com with a path, query or # part. Not broker.com alone, because companies have such names: Amazon.com, Inc.
  // The last part is in one case, so that "too high.Continue?Yes" is no address. US.AAPL/US.MSFT are stocks, as moomoo writes them.
  /(?<![\w.@-])(?!(?:US|HK|SH|SZ|SG|JP|AU|CA|MY)\.[A-Z])(?:(?:[\w-]+\.){2,}[a-z]{2,}|(?:[\w-]+\.)+(?:[a-z]{2,}|[A-Z]{2,})(?::\d+)?(?:\/|[?#]\S))\S*/g,
  // broker.com:8443, localhost:8443 or 10.0.0.1:8443. A shorter number may be a quantity or a code, and one with decimals is a price.
  /(?<![\w.@-])(?:(?:[a-z\d-]+\.)+[a-z]{2,}|localhost|\d+(?:\.\d+){3}):\d{4,5}(?![.,]?\d)\S*/g,
];
const NAMED_SECRET = /(?<![\w-])[\w-]*(?:code|token|key)=\S*/gi;

const oneLine = (text) => text.replace(/[\s\p{C}]+/gu, ' ').trim(); // \p{C}: control and invisible characters, some of which the database cannot store

/** A broker's own words without tags and links. */
const wordsOf = (value) => (typeof value !== 'string' ? '' : value
  .replace(/<\/?[a-z!][^<>]*>/gi, ' ')
  .replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, (entity) => ENTITIES[entity])
  .replace(/(?:https?:\/\/|www\.)[!-~]+/gi, ' ')); // only the characters of an address: Chinese words can follow it without a space

/** A broker's own words as plain text on one line, short, without web addresses and without anything that looks like a key, token or ID. */
export function cleanText(value) {
  const text = ADDRESSES.reduce((left, address) => left.replace(address, ' '), wordsOf(value))
    .replace(NAMED_SECRET, ' ')
    .replace(/[\w.+/=-]{20,}/g, (run) => (/\d|[a-z]{20}/i.test(run) ? ' ' : run)); // no word has 20 letters
  return oneLine(text).slice(0, 300).toWellFormed();
}

/** Whether cleanText gives all the words of a broker, apart from links. What it takes for an address or a key can be part of the order. */
export const isWhole = (value) => cleanText(value) === oneLine(wordsOf(value));
