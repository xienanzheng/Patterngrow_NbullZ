import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { BrokerError } from './errors.js';

const CIPHER = 'aes-256-gcm';
// Named, because older versions of Node also open a shorter tag, which is easier to forge.
const TAG = { authTagLength: 16 };

/** The 32 bytes of BROKER_ENCRYPTION_KEY, or null. Buffer skips what is not base64, so the text has to come out the same. */
function readKey() {
  const text = process.env.BROKER_ENCRYPTION_KEY ?? '';
  const key = Buffer.from(text, 'base64');
  return key.length === 32 && key.toString('base64') === text ? key : null;
}

export function isSecretBoxReady() {
  return readKey() !== null;
}

/** `value` as text that only opens with the same key and the same `context`. */
export function seal(value, context) {
  const key = readKey();
  if (!key) throw new BrokerError('NOT_SET_UP');
  const nonce = randomBytes(12);
  const cipher = createCipheriv(CIPHER, key, nonce, TAG).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return ['v1', ...[nonce, cipher.getAuthTag(), data].map((part) => part.toString('base64url'))].join('.');
}

/** Whatever the reason it does not open, the way out for the reader is to connect again. The cause is for the log. */
export function unseal(text, context) {
  const failed = (code) => new BrokerError('SIGN_IN_AGAIN', undefined, { cause: { code } });
  const key = readKey();
  if (!key) throw failed('NO_KEY');
  const [version, ...parts] = (text ?? '').split('.');
  if (version !== 'v1') throw failed('UNKNOWN_VERSION');
  try {
    const [nonce, tag, data] = parts.map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv(CIPHER, key, nonce, TAG).setAAD(Buffer.from(context)).setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString());
  } catch {
    throw failed('NOT_AUTHENTIC');
  }
}
