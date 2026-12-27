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

export function sendBrokerError(res, error) {
  if (!(error instanceof BrokerError)) return sendServerError(res, error);
  return res.status(ANSWERS[error.code][0]).json({ error: error.message, code: error.code });
}

/** A broker's own sentence as plain text on one line, without web addresses and without anything that looks like a key, token or ID. */
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<\/?[a-z!][^<>]*>/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\w.+/=-]{20,}/g, (run) => (/\d/.test(run) ? ' ' : run))
    .replace(/[\s\p{C}]+/gu, ' ') // \p{C}: control and invisible characters, some of which the database cannot store
    .trim()
    .slice(0, 300)
    .toWellFormed();
}
