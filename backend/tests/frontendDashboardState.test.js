import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updatePreferences } from '../../frontend/src/services/api.js';
import {
  ACCOUNT_DEFAULTS,
  accountKeeps,
  buildDashboardUrl,
  changeDashboardUrl,
  DASHBOARD_DEFAULTS,
  DASHBOARD_TABS,
  forecastForInterval,
  intervalForRange,
  lastLoadedSymbol,
  loadProblem,
  loadStrategy,
  matchesMarketCapBucket,
  mergeAccountSettings,
  mergeInitialState,
  nextTab,
  normalizeTicker,
  NOT_KEPT,
  parseCapital,
  parseDashboardUrl,
  preferencesToSave,
  rememberReturn,
  researchUrl,
  returnUrl,
  saveStrategy,
  selectCompareView,
  selectInsightsView,
  shouldSavePreferences,
  signOutAfter,
  stillPending,
  stockToLoad,
  takeReturn,
} from '../../frontend/src/utils/dashboardState.js';

const open = (search, preferences = null) =>
  mergeInitialState({ url: parseDashboardUrl(search), preferences, defaults: DASHBOARD_DEFAULTS });

describe('ticker input', () => {
  it('follows the server rule: only a .A or .B share class becomes a hyphen', () => {
    expect(normalizeTicker(' brk.b ')).toBe('BRK-B');
    for (const symbol of ['RY.TO', '^GSPC', 'BTC-USD', 'VOD.L']) expect(normalizeTicker(symbol)).toBe(symbol);
  });

  it('returns null for anything that cannot be a ticker', () => {
    for (const value of ['', '   ', 'APPLE INC', '<script>', 'https://a.b/c', 'A'.repeat(21), null, undefined, 42]) {
      expect(normalizeTicker(value)).toBeNull();
    }
  });
});

describe('dashboard URL', () => {
  it('reads tab, symbol and range from a shared link', () => {
    expect(parseDashboardUrl('?tab=alerts&symbol=msft&range=5y')).toEqual({ tab: 'alerts', symbol: 'MSFT', range: '5y' });
  });

  it.each([
    ['nothing at all', ''],
    ['an unknown tab', '?tab=orders'],
    ['an object property name as a tab', '?tab=constructor'],
    ['a bad symbol', '?symbol=%3Cscript%3E'],
    ['a bad range', '?range=99y'],
    ['empty values', '?tab=&symbol=&range='],
  ])('falls back when the link has %s', (_label, search) => {
    expect(parseDashboardUrl(search)).toEqual({ tab: null, symbol: null, range: null });
    expect(open(search)).toMatchObject({ tab: 'home', symbol: 'AAPL', range: '1y' });
  });

  it('keeps the valid parts of a link when another part is bad', () => {
    expect(parseDashboardUrl('?tab=nope&symbol=NVDA&range=6mo')).toEqual({ tab: null, symbol: 'NVDA', range: '6mo' });
  });

  it('writes the agreed address and survives a round trip with special characters', () => {
    expect(buildDashboardUrl({ tab: 'overview', symbol: 'AAPL', range: '1y' })).toBe('/dashboard?tab=overview&symbol=AAPL&range=1y');
    const state = { tab: 'watchlist', symbol: '^GSPC', range: 'max' };
    expect(parseDashboardUrl(buildDashboardUrl(state).split('?')[1])).toEqual(state);
  });

  it('maps every range to its bar interval and an unknown one to daily', () => {
    expect(['1d', '5d', '1mo', '1y', '5y', 'max'].map(intervalForRange)).toEqual(['5m', '15m', '1d', '1d', '1wk', '1mo']);
    expect(intervalForRange('99y')).toBe('1d');
  });
});

describe('the tab an address opens', () => {
  const saved = { last_symbol: 'TSLA', last_range: '6mo' };

  it('is My page, the first tab, when the address names nothing', () => {
    expect(DASHBOARD_TABS.slice(0, 2)).toEqual([{ id: 'home', label: 'My page' }, { id: 'overview', label: 'Stock' }]);
    expect(open('')).toMatchObject({ tab: 'home', symbol: 'AAPL' });
    expect(open('', saved)).toMatchObject({ tab: 'home', symbol: 'TSLA', range: '6mo' }); // a saved stock is not a wanted one
  });

  it('is the stock in an old link with a symbol or a period and no tab', () => {
    expect(open('?symbol=MSFT')).toMatchObject({ tab: 'overview', symbol: 'MSFT' });
    expect(open('?range=5y', saved)).toMatchObject({ tab: 'overview', symbol: 'TSLA', range: '5y' });
    expect(open('?tab=orders&symbol=MSFT')).toMatchObject({ tab: 'overview', symbol: 'MSFT' });
  });

  it('is the one it names, and My page keeps the stock for the Stock tab', () => {
    expect(open('?tab=home&symbol=MSFT')).toMatchObject({ tab: 'home', symbol: 'MSFT' });
    expect(changeDashboardUrl('?tab=home&symbol=MSFT', { tab: 'overview' })).toBe('/dashboard?tab=overview&symbol=MSFT');
    expect(open('?tab=overview')).toMatchObject({ tab: 'overview', symbol: 'AAPL', range: '1y' });
  });
});

describe('the stock to load', () => {
  // Goes through the addresses in order, as the page does, and says for each whether its stock is loaded.
  const loads = (...searches) => {
    let opened = null;
    return searches.map((search) => {
      const next = stockToLoad(opened, open(search));
      opened = next.opened;
      return next.wanted;
    });
  };

  it('is none on My page before a stock has been opened', () => {
    expect(loads('', '?tab=home&symbol=AAPL&range=1y')).toEqual([false, false]);
  });

  it('is never the one My page has in its address when Back leads there from another stock', () => {
    expect(loads('?tab=home&symbol=AAPL', '?tab=overview&symbol=NVDA', '?tab=home&symbol=AAPL', '?tab=overview&symbol=NVDA'))
      .toEqual([false, true, false, true]);
  });

  it('is not the opened one for a period that was not opened', () => {
    expect(loads('?tab=overview&symbol=NVDA&range=5y', '?tab=home&symbol=NVDA&range=1y')).toEqual([true, false]);
  });

  it('stays the same on the way to My page and back, so nothing is asked for again', () => {
    expect(loads('?tab=overview&symbol=NVDA', '?tab=home&symbol=NVDA', '?tab=overview&symbol=NVDA')).toEqual([true, true, true]);
  });

  it('is the one in the address on every other tab', () => {
    expect(loads('?tab=watchlist&symbol=NVDA', '?tab=alerts&symbol=MSFT', '?symbol=TSLA')).toEqual([true, true, true]);
  });

  // The period of the opened stock is the one that is saved.
  it('keeps the period it was opened with when Back goes several steps to My page', () => {
    const searches = ['?tab=home&symbol=AAPL&range=1y', '?tab=overview&symbol=NVDA&range=1y', '?tab=overview&symbol=NVDA&range=5y', '?tab=home&symbol=AAPL&range=1y'];
    const steps = searches.reduce((seen, search) => [...seen, stockToLoad(seen.at(-1) ?? null, open(search)).opened], []);
    expect(steps.map((opened) => opened?.range)).toEqual([undefined, '1y', '5y', '5y']);
  });

  it('is the same object while nothing changes, so the page does not draw itself without end', () => {
    const { opened } = stockToLoad(null, open('?tab=overview&symbol=NVDA'));
    expect(stockToLoad(opened, open('?tab=overview&symbol=NVDA')).opened).toBe(opened);
  });
});

describe('initial state', () => {
  const saved = {
    last_symbol: 'TSLA',
    last_range: '6mo',
    selected_indicators: ['rsi', 'macd'],
    forecast_model: 'steady',
    initial_capital: '2500',
  };

  it('uses defaults when there is no link and nothing saved', () => {
    expect(open('')).toEqual(DASHBOARD_DEFAULTS);
  });

  it('lets saved preferences beat defaults', () => {
    expect(open('', saved)).toEqual({
      tab: 'home', symbol: 'TSLA', range: '6mo', selectedIndicators: ['rsi', 'macd'], initialCapital: 2500,
    });
  });

  it('lets the link beat saved preferences, field by field', () => {
    expect(open('?symbol=NVDA', saved)).toMatchObject({ symbol: 'NVDA', range: '6mo', initialCapital: 2500 });
  });

  it('ignores saved values the page can no longer offer', () => {
    expect(open('', {
      last_symbol: 'NOT A TICKER', last_range: '2y', selected_indicators: ['gone'], initial_capital: 0,
    })).toEqual(DASHBOARD_DEFAULTS);
    expect(open('', { selected_indicators: ['gone', 'rsi', 'rsi', 'sma', 'macd', 'vwap', 'bollinger'] }).selectedIndicators)
      .toEqual(['rsi', 'sma', 'macd', 'vwap']);
  });

  it('keeps a chart whose lines were all switched off', () => {
    expect(open('', { selected_indicators: [] }).selectedIndicators).toEqual([]);
    expect(open('', { selected_indicators: null }).selectedIndicators).toEqual(DASHBOARD_DEFAULTS.selectedIndicators);
  });

  it('has no forecast to choose any more, whatever was saved', () => {
    for (const forecast_model of ['montecarlo', 'drift', 'steady']) expect(open('', { forecast_model })).toEqual(DASHBOARD_DEFAULTS);
    expect(DASHBOARD_DEFAULTS).not.toHaveProperty('forecastModel');
  });
});

describe('settings that follow the account', () => {
  const nothing = { strategy: null, secondOpinion: null }; // what a browser holds before the first choice
  const weights = { sma: 0, rsi: 50, macd: 50, bollinger: 0, stochastic: 0, adx: 0 };
  const account = { horizon_days: 5, second_opinion: false, strategy: 'macd', score_weights: weights };
  const merge = (preferences, browser = nothing) => mergeAccountSettings({ preferences, browser });

  it('are those of the account, also where this browser has others', () => {
    // Switched off is a choice too.
    expect(merge(account, { strategy: 'rsi', secondOpinion: true })).toEqual({
      settings: { horizonDays: 5, secondOpinion: false, strategy: 'macd', scoreWeights: weights }, toGive: {},
    });
  });

  it('are those of this browser before the defaults, one by one', () => {
    expect(merge({ strategy: 'macd' }, { strategy: 'rsi', secondOpinion: true }).settings)
      .toEqual({ ...ACCOUNT_DEFAULTS, strategy: 'macd', secondOpinion: true });
    for (const preferences of [null, {}, { horizon_days: null, second_opinion: null, strategy: null, score_weights: null }]) {
      expect(merge(preferences, { strategy: 'rsi', secondOpinion: null }).settings).toEqual({ ...ACCOUNT_DEFAULTS, strategy: 'rsi' });
    }
  });

  it('are the defaults when nobody chose: one month, the second opinion, the moving average, the standard weights', () => {
    expect(merge(null).settings).toEqual({
      horizonDays: 20, secondOpinion: true, strategy: 'sma',
      scoreWeights: { sma: 20, rsi: 20, macd: 20, bollinger: 15, stochastic: 15, adx: 10 },
    });
  });

  it('leave the second opinion off for somebody who turned it off, in the account or in this browser', () => {
    expect(merge({ second_opinion: false }).settings.secondOpinion).toBe(false);
    expect(merge(null, { ...nothing, secondOpinion: false }).settings.secondOpinion).toBe(false);
  });

  it('give the account what only this browser has, once', () => {
    const browser = { strategy: 'rsi', secondOpinion: false };
    expect(merge(null, browser).toGive).toEqual(browser);
    expect(merge({ second_opinion: true }, browser).toGive).toEqual({ strategy: 'rsi' });
    // The next visit, after they were saved.
    expect(merge({ strategy: 'rsi', second_opinion: false }, browser).toGive).toEqual({});
  });

  it('never give the account a default as if it were a choice, or it would beat the choice of another browser', () => {
    expect(merge(null).toGive).toEqual({});
  });

  it('leave out a saved strategy that is not offered any more', () => {
    expect(merge({ strategy: 'vwap' }, { ...nothing, strategy: 'rsi' })).toMatchObject({ settings: { strategy: 'rsi' }, toGive: { strategy: 'rsi' } });
    expect(merge({ strategy: 'vwap' }).settings.strategy).toBe('sma');
  });
});

describe('changing the address', () => {
  const saved = { last_symbol: 'TSLA', last_range: '6mo' };
  const query = (url) => url.slice(url.indexOf('?'));

  it('writes only what the link or the user chose, so saved settings that arrive later still apply', () => {
    const clicked = changeDashboardUrl('', { tab: 'watchlist' });
    expect(clicked).toBe('/dashboard?tab=watchlist');
    expect(open(query(clicked), saved)).toMatchObject({ tab: 'watchlist', symbol: 'TSLA', range: '6mo' });
  });

  it('keeps the parts of a shared link and drops the ones it could not use', () => {
    const clicked = changeDashboardUrl('?tab=orders&symbol=NVDA&range=99y', { tab: 'alerts' });
    expect(clicked).toBe('/dashboard?tab=alerts&symbol=NVDA');
    expect(open(query(clicked), saved)).toMatchObject({ tab: 'alerts', symbol: 'NVDA', range: '6mo' });
  });

  it('changes one part of a complete address and keeps the rest', () => {
    expect(changeDashboardUrl('?tab=overview&symbol=AAPL&range=1y', { range: '5y' })).toBe('/dashboard?tab=overview&symbol=AAPL&range=5y');
  });
});

describe('saving preferences', () => {
  it('saves only after a successful load that has reached the page', () => {
    expect(shouldSavePreferences({ loaded: true, applied: true })).toBe(true);
    expect(shouldSavePreferences({ loaded: false, applied: true })).toBe(false);
    expect(shouldSavePreferences({ loaded: true, applied: false })).toBe(false);
    expect(shouldSavePreferences({ loaded: false, applied: false })).toBe(false);
  });

  const page = { lastSymbol: 'AAPL', lastRange: '1y' };
  const weights = { sma: 0, rsi: 50, macd: 50, bollinger: 0, stochastic: 0, adx: 0 };
  const chosen = { horizonDays: 5, secondOpinion: true, strategy: 'rsi', scoreWeights: weights };
  const first = { ...chosen, ...page };

  it('sends a setting that follows the account until one save with it has succeeded, and never again', () => {
    expect(preferencesToSave({ prefs: page, pending: chosen, last: null })).toEqual(first);
    const pending = stillPending(chosen, first);
    expect(pending).toEqual({});
    // Another browser can have changed all four by now, and this page only opens another stock.
    expect(preferencesToSave({ prefs: { ...page, lastSymbol: 'MSFT' }, pending, last: page })).toEqual({ lastSymbol: 'MSFT', lastRange: '1y' });
  });

  it('sends it again after a save that failed, with whatever is new by then', () => {
    expect(preferencesToSave({ prefs: page, pending: chosen, last: null })).toEqual(first);
    expect(preferencesToSave({ prefs: { ...page, lastSymbol: 'MSFT' }, pending: chosen, last: null })).toEqual({ ...first, lastSymbol: 'MSFT' });
  });

  it('still sends one that was changed again while a save with the older choice was running', () => {
    const pending = stillPending({ ...chosen, strategy: 'macd', secondOpinion: false }, first);
    expect(pending).toEqual({ strategy: 'macd', secondOpinion: false });
    expect(preferencesToSave({ prefs: page, pending, last: page })).toEqual({ ...page, strategy: 'macd', secondOpinion: false });
  });

  it('sends nothing when the last save had the same and no setting waits', () => {
    expect(preferencesToSave({ prefs: { ...page }, pending: {}, last: page })).toBeNull();
  });

  it('sends a save that outlives the page, for when it is closed', async () => {
    const fetchMock = vi.fn(async () => new Response('{"preferences":{}}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await updatePreferences(page, 'made-up');
    vi.unstubAllGlobals();
    expect(fetchMock.mock.calls[0]).toEqual(['/api/user/preferences', expect.objectContaining({ method: 'PUT', keepalive: true, body: JSON.stringify(page) })]);
  });
});

describe('signing out', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for the save that is on its way, because it needs the session', async () => {
    const signOut = vi.fn();
    const done = signOutAfter(new Promise((resolve) => { setTimeout(resolve, 300); }), signOut);
    await vi.advanceTimersByTimeAsync(299);
    expect(signOut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    await done;
  });

  it('waits two seconds at most', async () => {
    const signOut = vi.fn();
    signOutAfter(new Promise(() => {}), signOut);
    await vi.advanceTimersByTimeAsync(1999);
    expect(signOut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('does not wait when there is nothing to save', async () => {
    const signOut = vi.fn();
    await signOutAfter(null, signOut);
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});

describe('where the settings are kept', () => {
  it('is only known from a saved row: before the SQL has been run it lacks the newer settings', () => {
    expect(accountKeeps({ preferences: { last_symbol: 'AAPL', horizon_days: null } })).toBe(true); // it could hold one
    expect(accountKeeps({ preferences: { last_symbol: 'AAPL' } })).toBe(false);
    expect(accountKeeps({ preferences: null })).toBeNull(); // nothing saved yet
  });

  it('is not the account when the server says that a part of a save is not set up', () => {
    expect(accountKeeps({ preferences: { last_symbol: 'AAPL', horizon_days: null }, notSetUp: true })).toBe(false);
  });

  it('names what is lost when the account cannot hold it', () => {
    expect(NOT_KEPT).toBe('This site cannot keep all of these in your account yet. The strategy and the second opinion stay in this browser. How far to look ahead and the score weights last until you reload the page.');
  });
});

describe('capital field', () => {
  it('accepts a positive amount up to the server limit and rejects the rest', () => {
    expect(parseCapital('2500.50')).toBe(2500.5);
    expect(parseCapital(' 100 ')).toBe(100);
    expect(parseCapital('1000000000')).toBe(1_000_000_000);
    for (const value of ['', ' ', '0', '-5', 'abc', '1000000001', 'Infinity', null]) expect(parseCapital(value)).toBeNull();
  });
});

describe('what stays on screen while a request runs', () => {
  const aapl = { symbol: 'AAPL', range: '1y' };
  const result = { key: 'AAPL/1y', payload: aapl };

  it('shows nothing and says loading before the first answer', () => {
    expect(selectInsightsView({ result: null, failure: null, requestKey: 'AAPL/1y', symbol: 'AAPL' }))
      .toEqual({ payload: null, loading: true, dimmed: false, error: null });
  });

  it('shows the answer to the current request at full strength', () => {
    expect(selectInsightsView({ result, failure: null, requestKey: 'AAPL/1y', symbol: 'AAPL' }))
      .toEqual({ payload: aapl, loading: false, dimmed: false, error: null });
  });

  it('keeps the last result, dimmed, when only a setting changes', () => {
    expect(selectInsightsView({ result, failure: null, requestKey: 'AAPL/5y', symbol: 'AAPL' }))
      .toEqual({ payload: aapl, loading: true, dimmed: true, error: null });
  });

  it('clears the numbers at once when the symbol changes', () => {
    expect(selectInsightsView({ result, failure: null, requestKey: 'MSFT/1y', symbol: 'MSFT' }))
      .toEqual({ payload: null, loading: true, dimmed: false, error: null });
  });

  it('never shows a payload for another symbol, even if it was filed under this request', () => {
    const wrong = { key: 'MSFT/1y', payload: aapl };
    expect(selectInsightsView({ result: wrong, failure: null, requestKey: 'MSFT/1y', symbol: 'MSFT' }).payload).toBeNull();
    expect(selectInsightsView({ result: { key: 'MSFT/1y', payload: {} }, failure: null, requestKey: 'MSFT/1y', symbol: 'MSFT' }).payload).toBeNull();
  });

  it('accepts the server spelling of a share class', () => {
    const payload = { symbol: 'BRK.B' };
    expect(selectInsightsView({ result: { key: 'k', payload }, failure: null, requestKey: 'k', symbol: 'BRK-B' }).payload).toBe(payload);
  });

  it('reports a failure without passing the old result off as the new one', () => {
    const failure = { key: 'AAPL/5y', message: 'Down', code: 'PROVIDER_UNAVAILABLE' };
    expect(selectInsightsView({ result, failure, requestKey: 'AAPL/5y', symbol: 'AAPL' }))
      .toEqual({ payload: aapl, loading: false, dimmed: true, error: failure });
  });

  it('drops an old failure as soon as another request starts', () => {
    expect(selectInsightsView({ result: null, failure: { key: 'ZZZZQ/1y', message: 'Down' }, requestKey: 'AAPL/1y', symbol: 'AAPL' }))
      .toEqual({ payload: null, loading: true, dimmed: false, error: null });
  });
});

describe('why the figures could not be loaded', () => {
  it('tells the provider, the connection and a refusal of the server apart', () => {
    expect(loadProblem({ message: 'Market data is unavailable.', code: 'PROVIDER_UNAVAILABLE', status: 503 })).toBe('The price provider is not answering right now.');
    expect(loadProblem({ message: 'Failed to fetch' })).toBe('The server could not be reached. Check your connection.');
    expect(loadProblem({ message: 'Too many requests. Wait a minute.', status: 429, code: null })).toBe('Too many requests. Wait a minute.');
  });
});

describe('the symbol the page opens with next time', () => {
  it('is the last one that loaded, never a ticker that was not found', () => {
    expect(lastLoadedSymbol({ key: 'k', payload: { symbol: 'BRK.B' } })).toBe('BRK-B');
    expect(lastLoadedSymbol(null)).toBeUndefined(); // left out of the request, so the saved one stays
    expect(JSON.stringify({ lastSymbol: lastLoadedSymbol(null), lastRange: '1y' })).toBe('{"lastRange":"1y"}');
  });
});

describe('returning from sign-in', () => {
  it('opens the dashboard address that asked for it', () => {
    expect(returnUrl('?symbol=nvda&range=5y')).toBe('/dashboard?symbol=NVDA&range=5y');
    expect(returnUrl('?tab=alerts')).toBe('/dashboard?tab=alerts');
  });

  it('takes nothing else along', () => {
    expect(returnUrl('?symbol=NVDA&code=abc&next=https://example.com')).toBe('/dashboard?symbol=NVDA');
  });

  it('opens My page when no stock was asked for', () => {
    for (const search of ['', null, '?symbol=not a ticker', '?next=//example.com']) expect(returnUrl(search)).toBe('/dashboard');
    expect(open('').tab).toBe('home');
  });

  it('keeps the stock for somebody who goes on without signing in', () => {
    expect(researchUrl('?tab=alerts&symbol=NVDA&range=6mo')).toBe('/research?symbol=NVDA&benchmark=SPY&range=6mo&view=price');
    expect(researchUrl('?symbol=NVDA&range=5y')).toBe('/research?symbol=NVDA&benchmark=SPY&range=1y&view=price'); // no such period there
    expect(researchUrl('')).toBe('/research');
  });

  it('is kept while Google has the page, and used once', () => {
    const stored = new Map();
    vi.stubGlobal('sessionStorage', {
      getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
    });
    rememberReturn('?symbol=NVDA&range=5y');
    expect(takeReturn()).toBe('/dashboard?symbol=NVDA&range=5y');
    expect(takeReturn()).toBe('/dashboard');
    // The stored text is checked like any other address.
    stored.set('pg:return:v1', '//example.com?symbol=NVDA');
    expect(takeReturn()).toBe('/dashboard');
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => rememberReturn('?symbol=NVDA')).not.toThrow();
    expect(takeReturn()).toBe('/dashboard');
    vi.unstubAllGlobals();
  });
});

describe('strategy to simulate', () => {
  const store = (saved) => {
    const stored = new Map(saved ? [['pg:strategy:v1', saved]] : []);
    vi.stubGlobal('localStorage', {
      getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
    });
  };
  afterEach(() => vi.unstubAllGlobals());

  it('is remembered on its own, apart from the indicators on the chart', () => {
    store();
    expect(loadStrategy('user-1')).toBeNull(); // nothing chosen here, which is not the same as the default
    saveStrategy('user-1', 'ensemble');
    expect(loadStrategy('user-1')).toBe('ensemble');
    expect(open('', { selected_indicators: ['rsi'] })).not.toHaveProperty('strategy');
  });

  it('is given only to the account that chose it, and each account has its own', () => {
    store();
    saveStrategy('user-1', 'ensemble');
    expect(loadStrategy('user-2')).toBeNull();
    saveStrategy('user-2', 'rsi');
    expect([loadStrategy('user-1'), loadStrategy('user-2')]).toEqual(['ensemble', 'rsi']);
  });

  it('goes to the first account that signs in when it is from before accounts were told apart', () => {
    store('macd');
    expect(loadStrategy('user-1')).toBe('macd');
    expect(loadStrategy('user-2')).toBeNull();
    expect(loadStrategy('user-1')).toBe('macd');
    saveStrategy('user-1', 'rsi');
    expect(loadStrategy('user-1')).toBe('rsi');
  });

  it('never is one that has no trading rule', () => {
    store('vwap');
    expect(loadStrategy('user-1')).toBeNull();
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadStrategy('user-1')).toBeNull();
    expect(() => saveStrategy('user-1', 'rsi')).not.toThrow();
  });

  it('is no longer offered as a line on the chart, which never drew one for the vote', () => {
    expect(open('', { selected_indicators: ['ensemble', 'rsi'] }).selectedIndicators).toEqual(['rsi']);
  });
});

describe('comparing with a second symbol', () => {
  const history = [{ date: '2026-12-24', close: 600 }];
  const answer = { request: 'first', symbol: 'SPY', range: '1y', interval: '1d', history };
  const failed = { request: 'first', symbol: 'SPY', range: '1y', interval: '1d', error: 'Please try again shortly.' };
  const view = (change) => selectCompareView({
    answer, request: 'first', compareSymbol: 'SPY', symbol: 'AAPL', payload: { range: '1y', interval: '1d' }, ...change,
  });

  it('says it is loading, then shows the prices or the error', () => {
    expect(view({ answer: null })).toEqual({ history: null, message: 'Loading SPY…' });
    expect(view()).toEqual({ history, message: '' });
    expect(view({ answer: failed })).toEqual({ history: null, message: 'Please try again shortly.' });
  });

  it('keeps the old line and drops the old error while the same prices are asked for again', () => {
    expect(view({ request: 'second' })).toEqual({ history, message: 'Loading SPY…' });
    expect(view({ request: 'second', answer: failed })).toEqual({ history: null, message: 'Loading SPY…' });
  });

  it('never draws prices of another period or another symbol', () => {
    expect(view({ payload: { range: '5y', interval: '1wk' } }).history).toBeNull();
    expect(view({ payload: null }).history).toBeNull();
    expect(view({ request: 'second', compareSymbol: 'QQQ' })).toEqual({ history: null, message: 'Loading QQQ…' });
  });

  it('has nothing to load without a second symbol', () => {
    expect(view({ compareSymbol: null })).toEqual({ history: null, message: '' });
    expect(view({ compareSymbol: 'AAPL' })).toEqual({ history: null, message: 'AAPL is already on the chart.' });
  });
});

describe('daily forecast on other bar sizes', () => {
  const points = Array.from({ length: 60 }, (_, index) => ({ day: index + 1 }));
  const days = (interval) => forecastForInterval(points, interval).map((point) => point.day);

  it('draws nothing on intraday charts', () => {
    for (const interval of ['5m', '15m', '1h']) expect(forecastForInterval(points, interval)).toEqual([]);
  });

  it('draws every point on daily, every 5th on weekly and every 21st on monthly charts, always up to the last day', () => {
    expect(forecastForInterval(points, '1d')).toEqual(points);
    expect(days('1wk')).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
    expect(days('1mo')).toEqual([21, 42, 60]);
  });

  it('treats a missing forecast as empty', () => {
    expect(forecastForInterval(null, '1d')).toEqual([]);
    expect(forecastForInterval(undefined, '1wk')).toEqual([]);
  });
});

describe('market cap filter', () => {
  it('ignores the case of stored values', () => {
    for (const stored of ['Mid', 'mid', ' MID ']) expect(matchesMarketCapBucket(stored, 'mid')).toBe(true);
    expect(matchesMarketCapBucket('Large', 'mid')).toBe(false);
  });

  it('keeps the promise of each label: over $10B includes mega caps, under $2B includes micro caps', () => {
    expect(['Mega', 'Large', 'Mid', 'Small', 'Micro'].filter((stored) => matchesMarketCapBucket(stored, 'large'))).toEqual(['Mega', 'Large']);
    expect(['Mega', 'Large', 'Mid', 'Small', 'Micro'].filter((stored) => matchesMarketCapBucket(stored, 'small'))).toEqual(['Small', 'Micro']);
  });

  it('matches everything when no size is chosen and never matches a missing size', () => {
    for (const selected of ['', null, undefined]) expect(matchesMarketCapBucket(null, selected)).toBe(true);
    expect(matchesMarketCapBucket(null, 'large')).toBe(false);
  });
});

describe('moving along the tabs with the keyboard', () => {
  const tabs = [{ id: 'overview' }, { id: 'watchlist' }, { id: 'alerts' }];

  it('goes to the neighbour and around the ends', () => {
    expect(nextTab(tabs, 'overview', 'ArrowRight')).toBe('watchlist');
    expect(nextTab(tabs, 'alerts', 'ArrowRight')).toBe('overview');
    expect(nextTab(tabs, 'overview', 'ArrowLeft')).toBe('alerts');
    expect(nextTab(tabs, 'watchlist', 'Home')).toBe('overview');
    expect(nextTab(tabs, 'watchlist', 'End')).toBe('alerts');
  });

  it('leaves every other key alone', () => {
    expect(nextTab(tabs, 'watchlist', 'Enter')).toBeNull();
    expect(nextTab(tabs, 'watchlist', 'ArrowDown')).toBeNull();
  });
});
