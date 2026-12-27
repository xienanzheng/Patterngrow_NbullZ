import { rateLimit } from 'express-rate-limit';

// Vercel serverless note: stores are per-instance memory, so these are
// best-effort cost bounds, not hard global guarantees. Acceptable at this scale.
export const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// Walk-forward evaluation is the most CPU-expensive route (logistic training,
// multiple folds) — cap it tighter than general reads.
export const evaluateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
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

// POST /order places paper trades against Alpaca — throttle per-user so a runaway
// client loop can't spam order submissions.
export const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip,
  message: { error: 'Order rate limit reached (20/minute). Try again later.' },
});
