import { readFile } from 'node:fs/promises';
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

  // Feeds each run the state the last one saved, as the cron route does.
  const flips = (labels, lastState = null) => {
    const alert = { symbol: 'AAPL', rule_type: 'conviction_flip', last_state: lastState };
    return labels.map((label) => {
      const outcome = evaluateAlertRule(alert, ctx({ conviction: { score: 0.2, label, votes: {} } }));
      alert.last_state = outcome.newState;
      return { fired: outcome.triggered, saved: outcome.newState };
    });
  };

  it('remembers the last buy or sell side through a neutral spell', () => {
    expect(flips(['Buy', 'Neutral', 'Sell'])).toEqual([
      { fired: false, saved: 'bullish' }, { fired: false, saved: 'bullish' }, { fired: true, saved: 'bearish' },
    ]);
    expect(flips(['Buy', 'Neutral', 'Buy']).some((run) => run.fired)).toBe(false);
    // A neutral start is not a side, so the first real one is remembered without an alert.
    expect(flips(['Neutral', 'Sell', 'Neutral', 'Strong Buy']).map((run) => run.fired)).toEqual([false, false, false, true]);
    expect(flips(['Neutral', 'Sell'], 'neutral').map((run) => run.fired)).toEqual([false, false]);
  });

  it('says what happened in plain words', () => {
    const flipped = evaluateAlertRule(
      { symbol: 'AAPL', rule_type: 'conviction_flip', last_state: 'bullish' },
      ctx({ conviction: { score: -0.7, label: 'Strong Sell', votes: {} } }),
    );
    expect(flipped.message).toBe('AAPL signal score turned from buy to sell: -0.70 (Strong Sell).');

    const above = { symbol: 'AAPL', rule_type: 'price_above', threshold: 95 };
    const below = { symbol: 'AAPL', rule_type: 'price_below', threshold: 105 };
    expect(evaluateAlertRule(above, ctx({ sessionFinished: true })).message).toBe('AAPL closed at 100.00, above your 95.00 level.');
    expect(evaluateAlertRule(below, ctx({ sessionFinished: true })).message).toBe('AAPL closed at 100.00, below your 105.00 level.');
    expect(evaluateAlertRule(above, ctx({ sessionFinished: false })).message).toBe('AAPL last price 100.00, above your 95.00 level.');
    expect(evaluateAlertRule(below, ctx({ sessionFinished: false })).message).toBe('AAPL last price 100.00, below your 105.00 level.');
    // With the currency, and with the decimals a price under a cent needs.
    expect(evaluateAlertRule(above, ctx({ currency: 'USD', sessionFinished: true })).message).toBe('AAPL closed at $100.00, above your $95.00 level.');
    expect(evaluateAlertRule({ ...above, symbol: 'SHIB-USD', threshold: 0.000011 }, ctx({ close: 0.0000123, currency: 'USD' })).message)
      .toBe('SHIB-USD last price $0.0000123, above your $0.0000110 level.');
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
  let currency;
  let telegram;
  let failing; // tickers Yahoo does not answer for

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T22:00:00Z') }); // Wednesday, 17:00 in New York
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
    vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
    vi.stubEnv('TWELVE_DATA_API_KEY', '');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    vi.stubEnv('TELEGRAM_CHAT_ID', '');
    vi.stubEnv('OWNER_USER_IDS', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    tables = {};
    failing = [];
    writes = [];
    priceRequests = [];
    closes = Array.from({ length: 250 }, (_, i) => 100 + i);
    currency = 'USD';

    vi.spyOn(supabaseAdmin, 'from').mockImplementation((table) => {
      const write = (kind) => async (row) => { writes.push({ table, kind, row }); return { error: null }; };
      const query = {
        insert: write('insert'),
        upsert: write('upsert'),
        update: (row) => ({ eq: () => write('update')(row) }),
        in: (column, values) => ({
          then: (resolve) => resolve({ data: tables[table].filter((row) => values.includes(row[column])), error: null }),
        }),
        maybeSingle: async () => ({ data: tables[table]?.[0] ?? null, error: null }),
        then: (resolve) => resolve({ data: tables[table] ?? [], error: null }),
      };
      for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
      return query;
    });
    telegram = { messages: [], answer: async () => new Response(JSON.stringify({ ok: true })) };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
      const url = new URL(target);
      if (url.hostname === 'api.telegram.org') {
        telegram.messages.push(JSON.parse(init.body).text);
        return telegram.answer();
      }
      priceRequests.push(`${url.pathname.split('/').at(-1)} ${url.searchParams.get('range')} ${url.searchParams.get('interval')}`);
      if (failing.includes(url.pathname.split('/').at(-1))) return new Response('', { status: 500 });
      const lastOpen = Date.parse('2026-12-23T14:30:00Z') / 1000;
      return new Response(JSON.stringify({ chart: { result: [{
        timestamp: closes.map((_, i) => lastOpen - (closes.length - 1 - i) * 86_400),
        meta: { currency, exchangeTimezoneName: 'America/New_York' },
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

  it('summarise and record a ticker once, under its normal name', async () => {
    tables.watchlists = [{ symbol: 'MSFT' }, { symbol: 'BRK.B' }, { symbol: 'BRK-B' }];
    expect((await run('daily-summary')).body.symbols).toBe(2);
    expect(priceRequests).toEqual(['BRK-B 1y 1d', 'MSFT 1y 1d']);
    const recorded = writes.map(({ table, row }) => `${table} ${[row].flat()[0].symbol}`).sort();
    expect(recorded.filter((entry) => entry.startsWith('decision_log'))).toEqual(['decision_log BRK-B', 'decision_log MSFT']);
    expect(recorded.join()).not.toContain('BRK.B');
  });

  const priceAlert = { id: 'alert-1', user_id: 'user-1', symbol: 'AAPL', rule_type: 'price_above', threshold: 300, last_state: 'below' };

  it.each([
    ['after the close', '2026-12-23T22:00:00Z', 'AAPL closed at $349.00, above your $300.00 level.'],
    ['during trading', '2026-12-23T18:00:00Z', 'AAPL last price $349.00, above your $300.00 level.'],
  ])('describe the price correctly %s', async (_label, now, message) => {
    vi.setSystemTime(new Date(now));
    tables.alerts = [priceAlert];
    expect((await run('run')).body).toMatchObject({ evaluated: 1, triggered: 1 });
    expect(writes.find((write) => write.table === 'alert_events').row.message).toBe(message);
    expect(writes.find((write) => write.table === 'alerts').row.last_state).toBe('above');
  });

  describe('daily summary delivery', () => {
    beforeEach(() => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-bot');
      vi.stubEnv('TELEGRAM_CHAT_ID', 'test-chat');
      tables.watchlists = [{ symbol: 'AAPL' }];
    });

    it('reports sent only when Telegram accepted the message', async () => {
      expect((await run('daily-summary')).body).toEqual({ sent: true, symbols: 1 });
      expect(telegram.messages).toHaveLength(1);
      expect(telegram.messages[0]).toMatch(/<b>AAPL<\/b> {2}\$349\.00[\s\S]*Signal score: <b>/);
    });

    it.each([
      ['refuses it', () => { telegram.answer = async () => new Response('{"ok":false}', { status: 400 }); }],
      ['cannot be reached', () => { telegram.answer = async () => { throw new Error('offline'); }; }],
      ['is not set up', () => { vi.stubEnv('TELEGRAM_BOT_TOKEN', ''); }],
    ])('reports not sent when Telegram %s', async (_label, breakIt) => {
      breakIt();
      const response = await run('daily-summary');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ sent: false, symbols: 1, reason: 'Telegram is not set up or did not accept the message.' });
    });

    it('names the tickers that could not be loaded, and says how many did not fit', async () => {
      tables.watchlists = Array.from({ length: 23 }, (_, i) => ({ symbol: `T${String.fromCharCode(65 + i)}` }));
      failing = ['TC', 'TD'];
      expect((await run('daily-summary')).body).toEqual({ sent: true, symbols: 18 });
      expect(telegram.messages[0]).toMatch(/\n\nCould not be loaded: TC, TD\.\n\n3 more on the watchlist\. This message holds the first 20 by ticker\.$/);
    });

    // Anybody could have an account; Telegram is one person's.
    it('is about the owner\'s watchlist and alerts when OWNER_USER_IDS is set', async () => {
      vi.stubEnv('OWNER_USER_IDS', 'owner-1, owner-2');
      tables.watchlists = [{ symbol: 'AAPL', user_id: 'owner-1' }, { symbol: 'SPAM', user_id: 'somebody' }];
      await run('daily-summary');
      expect(telegram.messages).toHaveLength(1);
      expect(telegram.messages[0]).not.toContain('SPAM');

      tables.alerts = [priceAlert, { ...priceAlert, id: 'alert-2', user_id: 'owner-2' }];
      expect((await run('run')).body.triggered).toBe(2); // the other person still sees theirs on the page
      expect(telegram.messages).toHaveLength(2);
    });

    it('gives the range of the forecast around the last price', async () => {
      await run('daily-summary');
      const [, lower, upper] = /\n {4}80% range in 60 trading days: \$(\d+\.\d\d) to \$(\d+\.\d\d)/.exec(telegram.messages[0]);
      expect(Number(lower)).toBeLessThan(349);
      expect(Number(upper)).toBeGreaterThan(349);
    });

    it.each([
      ['USD', '\\$'],
      ['GBp', 'GBp '],
    ])('writes every price of a stock quoted in %s in that currency', async (quoted, unit) => {
      currency = quoted;
      tables.watchlist_signals = [{ signal_date: '2026-12-22', signal: 'buy_medium', price: '340.5' }];
      await run('daily-summary');
      const [message] = telegram.messages;
      expect(message).toMatch(new RegExp(`<b>AAPL</b>  ${unit}349\\.00  `));
      expect(message).toMatch(new RegExp(`trading days: ${unit}\\d+\\.\\d\\d to ${unit}\\d+\\.\\d\\d\\n`));
      expect(message).toMatch(new RegExp(`Last signal: Buy \\(Medium Buy\\) @ ${unit}340\\.50 on `));
      expect(message.includes('$')).toBe(quoted === 'USD');
    });

    // A date alone is midnight UTC, which is still the day before in New York.
    it.each(['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati'])('dates the last signal as it is stored on a server in %s', async (zone) => {
      vi.stubEnv('TZ', zone);
      tables.watchlist_signals = [{ signal_date: '2026-12-21', signal: 'buy_medium', price: '340.5' }];
      await run('daily-summary');
      expect(telegram.messages[0]).toMatch(/Last signal: Buy \(Medium Buy\) @ \$340\.50 on Dec 21$/);
    });

    it('never calls a new listing neutral', async () => {
      closes = closes.slice(0, 20);
      await run('daily-summary');
      expect(telegram.messages[0]).toContain('Forecast: not enough history');
      expect(telegram.messages[0]).toContain('Signal score: not enough history');
      expect(telegram.messages[0]).not.toContain('Neutral');
      expect(writes.filter((write) => write.table === 'decision_log')).toEqual([]);
    });
  });

  it('save alerts under the normalised ticker', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const insert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }));
    supabaseAdmin.from.mockReturnValue({ insert });
    await request(app).post('/api/alerts').set('Authorization', 'Bearer fake')
      .send({ symbol: ' brk.b ', ruleType: 'conviction_flip' });
    expect(insert.mock.calls[0][0].symbol).toBe('BRK-B');
  });

  it('are timed after the US close in summer and winter', async () => {
    const { crons } = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    expect(crons).toEqual([
      { path: '/api/alerts/run', schedule: '0 22 * * 1-5' },
      { path: '/api/alerts/daily-summary', schedule: '30 22 * * 1-5' },
      { path: '/api/practice/run', schedule: '0 23 * * 1-5' },
    ]);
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
