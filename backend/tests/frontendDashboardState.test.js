import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_DEFAULTS,
  buildDashboardUrl,
  changeDashboardUrl,
  forecastForInterval,
  intervalForRange,
  matchesMarketCapBucket,
  mergeInitialState,
  normalizeTicker,
  parseCapital,
  parseDashboardUrl,
  selectCompareView,
  selectInsightsView,
  shouldSavePreferences,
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
    expect(open(search)).toMatchObject({ tab: 'overview', symbol: 'AAPL', range: '1y' });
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

describe('initial state', () => {
  const saved = {
    last_symbol: 'TSLA',
    last_range: '6mo',
    selected_indicators: ['rsi', 'macd'],
    forecast_model: 'ar',
    initial_capital: '2500',
  };

  it('uses defaults when there is no link and nothing saved', () => {
    expect(open('')).toEqual(DASHBOARD_DEFAULTS);
  });

  it('lets saved preferences beat defaults', () => {
    expect(open('', saved)).toEqual({
      tab: 'overview', symbol: 'TSLA', range: '6mo', selectedIndicators: ['rsi', 'macd'], forecastModel: 'ar', initialCapital: 2500,
    });
  });

  it('lets the link beat saved preferences, field by field', () => {
    expect(open('?symbol=NVDA', saved)).toMatchObject({ symbol: 'NVDA', range: '6mo', forecastModel: 'ar' });
  });

  it('ignores saved values the page can no longer offer', () => {
    expect(open('', {
      last_symbol: 'NOT A TICKER', last_range: '2y', selected_indicators: ['gone'], forecast_model: 'prophet', initial_capital: 0,
    })).toEqual(DASHBOARD_DEFAULTS);
    expect(open('', { selected_indicators: ['gone', 'rsi', 'rsi', 'sma', 'macd', 'vwap', 'bollinger'] }).selectedIndicators)
      .toEqual(['rsi', 'sma', 'macd', 'vwap']);
  });

  it('reads the retired Holt model as drift', () => {
    expect(open('', { forecast_model: 'holt' }).forecastModel).toBe('drift');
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
    expect(selectInsightsView({ result, failure: { key: 'AAPL/5y', message: 'Down' }, requestKey: 'AAPL/5y', symbol: 'AAPL' }))
      .toEqual({ payload: aapl, loading: false, dimmed: true, error: 'Down' });
  });

  it('drops an old failure as soon as another request starts', () => {
    expect(selectInsightsView({ result: null, failure: { key: 'ZZZZQ/1y', message: 'Down' }, requestKey: 'AAPL/1y', symbol: 'AAPL' }))
      .toEqual({ payload: null, loading: true, dimmed: false, error: null });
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

  it('draws every point on daily, every 5th on weekly and every 21st on monthly charts', () => {
    expect(forecastForInterval(points, '1d')).toEqual(points);
    expect(days('1wk')).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
    expect(days('1mo')).toEqual([21, 42]);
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
