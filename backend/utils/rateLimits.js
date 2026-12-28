import { rateLimit } from 'express-rate-limit';

// Vercel serverless note: stores are per-instance memory, so these are
// best-effort cost bounds, not hard global guarantees. Acceptable at this scale.
const tryAgain = ({ rateLimit: { resetTime } }) => {
  const seconds = Math.max(1, Math.ceil((resetTime - Date.now()) / 1000));
  return { error: `Too many requests. Please try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.` };
};

// Opening one stock makes about seven requests, so this is some 40 stocks a minute.
export const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tryAgain,
});

// One stock's analysis: up to four Yahoo requests.
export const insightsLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tryAgain,
});

// Walk-forward evaluation is the most CPU-expensive route (logistic training,
// multiple folds) — cap it tighter than general reads.
export const evaluateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tryAgain,
});

// Mounted after requireAuth, so req.user is always present — no IP fallback needed.
export const chatLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { error: 'Chat rate limit reached (20/hour). Try again later.' },
});

// GET /watchlist/scan makes up to 60 Yahoo history requests per call, six at a time —
// cap per-user polling so one user can't exhaust the shared upstream quota.
export const scanLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Scan rate limit reached (5 per 5 minutes). Try again later.' },
});

// GET /watchlist/quotes makes up to 60 requests per call, but prices are cached for 5 minutes.
export const quotesLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Watchlist price limit reached (20/minute). Try again later.' },
});

// GET /home/stocks makes up to 60 Yahoo history requests per call, but what it loads is kept for 5 minutes.
// Mounted after requireAuth, so req.user is always present.
export const homeStocksLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { error: 'You can load your stocks 20 times a minute. Try again in a minute.' },
});

// POST /watchlist asks Yahoo for the ticker and saves it.
export const addLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'You can add 30 tickers a minute. Try again in a minute.' },
});

// GET /positions fetches up to 30 quotes + 1 SPY history per call — throttle
// per-user to bound the fan-out to Yahoo Finance.
export const portfolioLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Portfolio rate limit reached (10/minute). Try again later.' },
});

// GET /predictions fetches up to 20 histories when calls are due, and POST one.
// Mounted after requireAuth, so req.user is always present.
export const predictionsLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { error: 'You can load or change predictions 30 times a minute. Try again in a minute.' },
});

// A preview, a confirm and an answer to a broker's question count together, so a runaway client loop can't spam a broker with orders.
export const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Order rate limit reached (20/minute). Try again later.' },
});

// Accounts, holdings, new keys and a new sign-in count together. Each of them asks a broker, which has a limit of its own, and
// keys must not be tried out through this server.
export const brokerReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Broker request limit reached (30/minute). Try again in a minute.' },
});

// Apart from the others, so that reading never keeps anybody from cancelling an order.
export const cancelLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'You can cancel 30 orders a minute. Try again in a minute.' },
});
