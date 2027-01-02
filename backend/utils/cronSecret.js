import crypto from 'crypto';

/** Whether a request comes from Vercel's scheduler, which sends CRON_SECRET and not the sign-in of a reader. */
export function verifyCronSecret(req) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.authorization ?? '';
  const expected = `Bearer ${secret}`;
  const headerBuf = Buffer.from(header);
  const expectedBuf = Buffer.from(expected);
  return secret && headerBuf.length === expectedBuf.length && crypto.timingSafeEqual(headerBuf, expectedBuf);
}
