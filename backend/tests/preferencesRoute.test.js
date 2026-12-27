import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { supabaseAdmin } from '../utils/supabaseClient.js';

describe('preferences route', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('serves the frontend contract at GET /api/user/preferences', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: null, error: { code: 'PGRST116' } }),
        }),
      }),
    });

    const res = await request(app)
      .get('/api/user/preferences')
      .set('Authorization', 'Bearer fake-token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ preferences: null });
  });

  it('serves the frontend contract at PUT /api/user/preferences', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    });
    const single = vi.fn().mockResolvedValue({
      data: {
        last_symbol: 'MSFT',
        last_range: '1y',
        selected_indicators: ['sma'],
        forecast_model: 'steady',
        initial_capital: 25_000,
      },
      error: null,
    });
    const upsert = vi.fn().mockReturnValue({
      select: () => ({ single }),
    });
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });

    const res = await request(app)
      .put('/api/user/preferences')
      .set('Authorization', 'Bearer fake-token')
      .send({ lastSymbol: 'msft', forecastModel: 'drift', initialCapital: 25_000 });

    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'user-1',
      last_symbol: 'MSFT',
      forecast_model: 'steady',
      initial_capital: 25_000,
    }), { onConflict: 'user_id' });
    expect(res.body.preferences.last_symbol).toBe('MSFT');
  });

  it('saves a long ticker whole, and nothing that cannot be one', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const upsert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });
    const saved = [];
    for (const lastSymbol of [' brk.b ', '0p0000abcd.to', 'not a ticker', 'A'.repeat(21), 7]) {
      await request(app).put('/api/user/preferences').set('Authorization', 'Bearer fake-token').send({ lastSymbol });
      saved.push(upsert.mock.lastCall[0].last_symbol);
    }
    expect(saved).toEqual(['BRK-B', '0P0000ABCD.TO', undefined, undefined, undefined]);
  });

  it.each([...['drift', 'ar', 'montecarlo', 'simple', 'arima', 'holt', 'prophet', 'steady'].map((name) => [name, 'steady']), [null, null]])(
    'reads a saved forecast model of %s as %s', async (saved, shown) => {
      vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
      vi.spyOn(supabaseAdmin, 'from').mockReturnValue({
        select: () => ({ eq: () => ({ single: async () => ({
          data: { last_symbol: 'MSFT', forecast_model: saved }, error: null,
        }) }) }),
      });
      const res = await request(app).get('/api/user/preferences').set('Authorization', 'Bearer fake-token');
      expect(res.body.preferences).toEqual({ last_symbol: 'MSFT', forecast_model: shown });
    },
  );

  it('saves a retired model as the one there is now and ignores an unknown one', async () => {
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const upsert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }));
    vi.spyOn(supabaseAdmin, 'from').mockReturnValue({ upsert });
    for (const forecastModel of ['holt', 'lstm']) {
      await request(app).put('/api/user/preferences').set('Authorization', 'Bearer fake-token').send({ forecastModel });
    }
    expect(upsert.mock.calls[0][0].forecast_model).toBe('steady');
    expect(upsert.mock.calls[1][0]).not.toHaveProperty('forecast_model');
  });
});

describe('settings that follow the account', () => {
  const FIRST_COLUMNS = ['user_id', 'last_symbol', 'last_range', 'selected_indicators', 'forecast_model', 'initial_capital', 'updated_at'];
  const ALL_COLUMNS = [...FIRST_COLUMNS, 'horizon_days', 'second_opinion', 'strategy', 'score_weights', 'last_seen_at', 'previous_seen_at'];
  const WEIGHTS = { sma: 0, rsi: 100, macd: 12.5, bollinger: 15, stochastic: 15, adx: 10 };
  let columns;
  let rows;

  // Answers like the database: a column it does not have is refused, by PostgREST on a write and by Postgres on a read.
  function table() {
    let error = null;
    let found = rows;
    let answer;
    const query = {
      upsert: (values) => {
        if (Object.keys(values).every((column) => columns.includes(column))) {
          const row = rows.find((other) => other.user_id === values.user_id);
          if (row) Object.assign(row, values);
          else rows.push({ ...Object.fromEntries(columns.map((column) => [column, null])), ...values });
          found = rows.filter((other) => other.user_id === values.user_id);
        } else error = { code: 'PGRST204', message: "Could not find a column of 'user_preferences' in the schema cache" };
        return query;
      },
      select: (names) => {
        const wanted = names === '*' ? columns : names.split(', ');
        if (!wanted.every((name) => columns.includes(name))) error ??= { code: '42703', message: 'column does not exist' };
        answer = (row) => Object.fromEntries(wanted.map((name) => [name, row[name]]));
        return query;
      },
      eq: (column, value) => { found = found.filter((row) => row[column] === value); return query; },
      single: async () => (error || !found.length ? { data: null, error: error ?? { code: 'PGRST116' } } : { data: answer(found[0]), error: null }),
    };
    return query;
  }

  beforeEach(() => {
    columns = ALL_COLUMNS;
    rows = [];
    vi.spyOn(supabaseAdmin.auth, 'getUser').mockImplementation(async (token) => ({ data: { user: { id: token } }, error: null }));
    vi.spyOn(supabaseAdmin, 'from').mockImplementation(table);
  });

  const answer = async (test, user = 'user-1') => {
    const { status, body } = await test.set('Authorization', `Bearer ${user}`);
    expect(status).toBe(200);
    return body;
  };
  const put = (body) => answer(request(app).put('/api/user/preferences').send(body));
  const load = async (user) => (await answer(request(app).get('/api/user/preferences'), user)).preferences;
  const save = async (body) => {
    const { preferences, ...rest } = await put(body);
    expect(rest).toEqual({}); // nothing was left out
    return preferences;
  };
  const NOTHING_SAVED = {
    last_symbol: null, last_range: null, selected_indicators: null, forecast_model: null, initial_capital: null,
    horizon_days: null, second_opinion: null, strategy: null, score_weights: null,
  };

  it.each([
    ['horizonDays', 'horizon_days', 5],
    ['horizonDays', 'horizon_days', 20],
    ['horizonDays', 'horizon_days', 60],
    ['secondOpinion', 'second_opinion', true],
    ['secondOpinion', 'second_opinion', false],
    ['strategy', 'strategy', 'ensemble'],
    ['strategy', 'strategy', 'sma'],
    ['scoreWeights', 'score_weights', WEIGHTS],
  ])('saves %s and reads it back as %s (%j)', async (name, column, value) => {
    const expected = { ...NOTHING_SAVED, [column]: value };
    expect(await save({ [name]: value })).toEqual(expected);
    expect(await load()).toEqual(expected);
    expect(await load('user-2')).toBeNull();
  });

  it('changes only what is sent', async () => {
    await save({ lastSymbol: 'MSFT', horizonDays: 5, secondOpinion: true });
    await save({ horizonDays: 60 });
    expect(await load()).toEqual({ ...NOTHING_SAVED, last_symbol: 'MSFT', horizon_days: 60, second_opinion: true });
  });

  it.each([
    ['horizonDays', [7, 0, '20', [20], null]],
    ['secondOpinion', ['yes', 1, 0, null]],
    ['strategy', ['vwap', 'SMA', ['sma'], null]],
    ['scoreWeights', [
      null, 'equal', 5, [1, 1, 1, 1, 1, 1], {}, { ...WEIGHTS, adx: undefined }, { ...WEIGHTS, vwap: 1 },
      { ...WEIGHTS, sma: -1 }, { ...WEIGHTS, sma: 100.5 }, { ...WEIGHTS, sma: '20' }, { ...WEIGHTS, sma: null },
      { sma: 0, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 },
    ]],
  ])('leaves out a %s that cannot be one, and saves the rest', async (name, values) => {
    const good = { lastSymbol: 'MSFT', horizonDays: 60, secondOpinion: false, strategy: 'macd', scoreWeights: WEIGHTS };
    const saved = { ...NOTHING_SAVED, last_symbol: 'MSFT', horizon_days: 60, second_opinion: false, strategy: 'macd', score_weights: WEIGHTS };
    const column = { horizonDays: 'horizon_days', secondOpinion: 'second_opinion', strategy: 'strategy', scoreWeights: 'score_weights' }[name];
    for (const value of values) {
      rows = [];
      expect(await save({ ...good, [name]: value })).toEqual({ ...saved, [column]: null });
    }
  });

  it('saves and reads the first settings in a database without the new columns, and says that the others were left out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    columns = FIRST_COLUMNS;
    const first = { last_symbol: 'MSFT', last_range: '6mo', selected_indicators: ['sma'], forecast_model: 'steady', initial_capital: 25_000 };
    expect(await put({
      lastSymbol: 'MSFT', lastRange: '6mo', selectedIndicators: ['sma'], forecastModel: 'steady', initialCapital: 25_000,
      horizonDays: 5, secondOpinion: true, strategy: 'rsi', scoreWeights: WEIGHTS,
    })).toEqual({ preferences: first, notSetUp: true });
    expect(warn.mock.calls).toEqual([
      ['PUT /api/user/preferences is not set up (PGRST204):', "Could not find a column of 'user_preferences' in the schema cache"],
    ]);
    expect(await load()).toEqual(first);
    // Without one of the others nothing is left out.
    expect(await save({ lastSymbol: 'KO' })).toEqual({ ...first, last_symbol: 'KO' });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
