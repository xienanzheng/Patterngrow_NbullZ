import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { evaluateAlertRule } from '../utils/alertRules.js';
import { filterNewSignalRows, recommendedAction } from '../routes/alerts.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

const ctx = (overrides = {}) => ({
  close: 100,
  rsiSeries: [50, 50, 50],
  conviction: { score: 0.3, label: 'Buy', votes: {} },
  ...overrides,
});

describe('evaluateAlertRule', () => {
  it('price_above triggers only past the threshold', () => {
    const alert = { symbol: 'AAPL', rule_type: 'price_above', threshold: 95 };
    expect(evaluateAlertRule(alert, ctx()).triggered).toBe(true);
    expect(evaluateAlertRule({ ...alert, threshold: 105 }, ctx()).triggered).toBe(false);
  });

  it('level rules are edge-triggered: no re-fire while the condition holds', () => {
    const alert = { symbol: 'AAPL', rule_type: 'price_above', threshold: 95, last_state: null };
    const first = evaluateAlertRule(alert, ctx());
    expect(first.triggered).toBe(true);
    expect(first.newState).toBe('above');
    // Next run with the stored state: condition still true, but no new event.
    const second = evaluateAlertRule({ ...alert, last_state: 'above' }, ctx());
    expect(second.triggered).toBe(false);
    expect(second.newState).toBe('above');
    // Price drops back, state resets, then a re-entry fires again.
    const reset = evaluateAlertRule({ ...alert, last_state: 'above' }, ctx({ close: 90 }));
    expect(reset.triggered).toBe(false);
    expect(reset.newState).toBe('below');
    expect(evaluateAlertRule({ ...alert, last_state: 'below' }, ctx()).triggered).toBe(true);
  });

  it('price_below triggers under the threshold', () => {
    const alert = { symbol: 'AAPL', rule_type: 'price_below', threshold: 105 };
    expect(evaluateAlertRule(alert, ctx()).triggered).toBe(true);
  });

  it('rsi rules require the 2-session confirmed state', () => {
    const alert = { symbol: 'AAPL', rule_type: 'rsi_overbought' };
    expect(evaluateAlertRule(alert, ctx({ rsiSeries: [65, 71, 74] })).triggered).toBe(true);
    expect(evaluateAlertRule(alert, ctx({ rsiSeries: [65, 68, 74] })).triggered).toBe(false);
  });

  it('conviction_flip triggers only when conviction crosses bullish to bearish or vice versa', () => {
    const alert = { symbol: 'AAPL', rule_type: 'conviction_flip', last_state: 'Neutral' };
    const outcome = evaluateAlertRule(alert, ctx());
    expect(outcome.triggered).toBe(false);
    expect(outcome.newState).toBe('bullish');
    const sameSide = evaluateAlertRule(
      { ...alert, last_state: 'Buy' },
      ctx({ conviction: { score: 0.7, label: 'Strong Buy', votes: {} } }),
    );
    expect(sameSide.triggered).toBe(false);
    const flipped = evaluateAlertRule(
      { ...alert, last_state: 'Medium Buy' },
      ctx({ conviction: { score: -0.7, label: 'Strong Sell', votes: {} } }),
    );
    expect(flipped.triggered).toBe(true);
    expect(flipped.newState).toBe('bearish');
    // first run (no stored state) primes but does not trigger
    const primed = evaluateAlertRule({ ...alert, last_state: null }, ctx());
    expect(primed.triggered).toBe(false);
    expect(primed.newState).toBe('bullish');
  });
});

describe('alerts routes', () => {
  it('CRUD requires auth', async () => {
    expect((await request(app).get('/api/alerts')).status).toBe(401);
    expect((await request(app).post('/api/alerts').send({})).status).toBe(401);
  });

  it('cron run requires CRON_SECRET', async () => {
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'testsecret';
    const denied = await request(app).get('/api/alerts/run');
    expect(denied.status).toBe(401);
    const wrong = await request(app).get('/api/alerts/run').set('Authorization', 'Bearer nope');
    expect(wrong.status).toBe(401);
    if (prev) process.env.CRON_SECRET = prev;
    else delete process.env.CRON_SECRET;
  });

  it('cron run rejects when CRON_SECRET is unset', async () => {
    const prev = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const res = await request(app).get('/api/alerts/run').set('Authorization', 'Bearer anything');
    expect(res.status).toBe(401);
    if (prev) process.env.CRON_SECRET = prev;
  });
});

describe('scheduled runs', () => {
  let tables;
  let writes;
  let priceRequests;
  let closes;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T22:00:00Z') }); // Wednesday, 17:00 in New York
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    vi.stubEnv('TELEGRAM_CHAT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    tables = {};
    writes = [];
    priceRequests = [];
    closes = Array.from({ length: 250 }, (_, i) => 100 + i);

    vi.spyOn(supabaseAdmin, 'from').mockImplementation((table) => {
      const write = (kind) => async (row) => { writes.push({ table, kind, row }); return { error: null }; };
      const query = {
        insert: write('insert'),
        upsert: write('upsert'),
        update: (row) => ({ eq: () => write('update')(row) }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve) => resolve({ data: tables[table] ?? [], error: null }),
      };
      for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
      return query;
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
      const url = new URL(target);
      priceRequests.push(`${url.pathname.split('/').at(-1)} ${url.searchParams.get('range')} ${url.searchParams.get('interval')}`);
      const lastOpen = Date.parse('2026-12-23T14:30:00Z') / 1000;
      return new Response(JSON.stringify({ chart: { result: [{
        timestamp: closes.map((_, i) => lastOpen - (closes.length - 1 - i) * 86_400),
        meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
        indicators: { quote: [{
          open: closes, close: closes, high: closes.map((c) => c + 1), low: closes.map((c) => c - 1), volume: closes.map(() => 1000),
        }] },
      }] } }));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const run = (path) => request(app).get(`/api/alerts/${path}`).set('Authorization', 'Bearer test-cron-secret');

  it('score every stock on one year of daily prices', async () => {
    tables.alerts = [{ id: 'alert-1', user_id: 'user-1', symbol: 'AAPL', rule_type: 'conviction_flip', last_state: null }];
    tables.watchlists = [{ symbol: 'MSFT' }];
    expect((await run('run')).status).toBe(200);
    expect((await run('daily-summary')).status).toBe(200);
    expect(priceRequests).toEqual(['AAPL 1y 1d', 'MSFT 1y 1d']);
  });
});

// recommendedAction — pure function, maps 7-tier conviction labels to 4-state actions.
// Direction-aware: requires lastDir ('buy', 'sell', or null) to make position-aware recommendations.
describe('recommendedAction', () => {
  it('Strong Buy + no position → consider_buy', () => {
    expect(recommendedAction('Strong Buy', null)).toBe('consider_buy');
  });
  it('Strong Buy + in long → hold_long', () => {
    expect(recommendedAction('Strong Buy', 'buy')).toBe('hold_long');
  });
  it('Strong Sell + in long → consider_sell', () => {
    expect(recommendedAction('Strong Sell', 'buy')).toBe('consider_sell');
  });
  it('Strong Sell + no position → hold_flat', () => {
    expect(recommendedAction('Strong Sell', null)).toBe('hold_flat');
  });
  it('Neutral + in long → hold_long', () => {
    expect(recommendedAction('Neutral', 'buy')).toBe('hold_long');
  });
  it('null label + any position → hold_flat or hold_long depending on position', () => {
    expect(recommendedAction(null, null)).toBe('hold_flat');
    expect(recommendedAction(null, 'buy')).toBe('hold_long');
  });
});

// Direction-aware dedup — pure logic tests, no DB needed.
describe('filterNewSignalRows — direction-aware dedup', () => {
  const makeHistory = (dates) => dates.map((date) => ({ date, close: 100 }));
  const makeSig = (signal) => ({ signal, numericSignal: signal.startsWith('buy') ? 1 : signal.startsWith('sell') ? -1 : 0 });

  it('a buy signal after a sell is persisted', () => {
    const history = makeHistory(['2025-01-11']);
    const signals = [makeSig('buy_strong')];
    const lastCommitted = { signal_date: '2025-01-10', signal: 'sell_medium', price: 95 };
    const rows = filterNewSignalRows(history, signals, lastCommitted);
    expect(rows).toHaveLength(1);
    expect(rows[0].signal).toBe('buy_strong');
  });

  it('a buy signal after a buy is skipped (same direction)', () => {
    const history = makeHistory(['2025-01-11']);
    const signals = [makeSig('buy_weak')];
    const lastCommitted = { signal_date: '2025-01-10', signal: 'buy_medium', price: 95 };
    const rows = filterNewSignalRows(history, signals, lastCommitted);
    expect(rows).toHaveLength(0);
  });

  it('a sell signal after a buy is persisted', () => {
    const history = makeHistory(['2025-01-11']);
    const signals = [makeSig('sell_strong')];
    const lastCommitted = { signal_date: '2025-01-10', signal: 'buy_strong', price: 95 };
    const rows = filterNewSignalRows(history, signals, lastCommitted);
    expect(rows).toHaveLength(1);
    expect(rows[0].signal).toBe('sell_strong');
  });

  it('a sell signal when no prior position (lastCommitted=null) is skipped', () => {
    const history = makeHistory(['2025-01-11']);
    const signals = [makeSig('sell_weak')];
    const rows = filterNewSignalRows(history, signals, null);
    expect(rows).toHaveLength(0);
  });

  it('a sell signal after a sell is skipped (same direction + no open position)', () => {
    const history = makeHistory(['2025-01-11']);
    const signals = [makeSig('sell_medium')];
    const lastCommitted = { signal_date: '2025-01-10', signal: 'sell_strong', price: 95 };
    const rows = filterNewSignalRows(history, signals, lastCommitted);
    expect(rows).toHaveLength(0);
  });

  it('retains every alternating event in a catch-up batch', () => {
    const history = makeHistory(['2025-01-11', '2025-01-12', '2025-01-13']);
    const signals = ['buy_strong', 'sell_medium', 'buy_weak'].map(makeSig);
    expect(filterNewSignalRows(history, signals, null).map((row) => row.signal))
      .toEqual(['buy_strong', 'sell_medium', 'buy_weak']);
  });

  it('deduplicates against the latest accepted event within the batch', () => {
    const history = makeHistory(['2025-01-11', '2025-01-12', '2025-01-13', '2025-01-14']);
    const signals = ['sell_medium', 'sell_weak', 'buy_weak', 'sell_strong'].map(makeSig);
    const lastCommitted = { signal_date: '2025-01-10', signal: 'buy_medium', price: 95 };
    expect(filterNewSignalRows(history, signals, lastCommitted).map((row) => [row.signalDate, row.signal]))
      .toEqual([['2025-01-11', 'sell_medium'], ['2025-01-13', 'buy_weak'], ['2025-01-14', 'sell_strong']]);
  });

  it('does not let old or neutral observations change the last accepted direction', () => {
    const history = makeHistory(['2025-01-09', '2025-01-10', '2025-01-11', '2025-01-12', '2025-01-13']);
    const signals = ['sell_strong', 'sell_strong', 'hold', 'buy_weak', 'sell_medium'].map(makeSig);
    const lastCommitted = { signal_date: '2025-01-10', signal: 'buy_medium', price: 95 };
    expect(filterNewSignalRows(history, signals, lastCommitted).map((row) => row.signalDate))
      .toEqual(['2025-01-13']);
  });
});
