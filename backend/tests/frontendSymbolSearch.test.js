import { afterEach, describe, expect, it, vi } from 'vitest';
import { addRecent, enterChoice, loadRecents, RECENT_LIMIT, sameSymbol, saveRecents } from '../../frontend/src/utils/symbolSearch.js';

const FORD = [{ symbol: 'F', name: 'Ford Motor Company' }, { symbol: 'FORD', name: 'Forward Industries, Inc.' }];
const APPLE = [{ symbol: 'AAPL', name: 'Apple Inc.' }, { symbol: 'APLE', name: 'Apple Hospitality REIT, Inc.' }];

describe('Enter in the search field', () => {
  const press = (text, results = null, active = -1) => enterChoice({ text, results, active });
  const opens = (text, results, active) => press(text, results, active).symbol;

  it.each([
    ['AAPL', 'AAPL'], [' BRK.B ', 'BRK-B'], ['^GSPC', '^GSPC'], ['BTC-USD', 'BTC-USD'], ['RY.TO', 'RY.TO'], ['7203.T', '7203.T'],
    ['ES=F', 'ES=F'], ['DX-Y.NYB', 'DX-Y.NYB'],
  ])('opens %s in capitals without waiting for results', (text, symbol) => {
    expect(press(text)).toEqual({ symbol, name: null });
  });

  it.each(['apple', 'ford', 'aapl', 'brk.b', 'microsoft', 'berkshire hathaway', '3M', '3m', 'Coca-Cola', 'COCA-COLA', 'T-Mobile'])(
    'waits for results when "%s" could be a name', (text) => {
      expect(press(text)).toEqual({ wait: true });
    },
  );

  it('opens a recent symbol at once, however it is typed', () => {
    const recents = [{ symbol: 'BRK-B', name: 'Berkshire Hathaway Inc.' }, { symbol: 'LLY', name: null }];
    expect(enterChoice({ text: 'brk.b', results: null, recents })).toEqual({ symbol: 'BRK-B', name: 'Berkshire Hathaway Inc.' });
    expect(enterChoice({ text: 'lly', results: null, recents })).toEqual({ symbol: 'LLY', name: null });
    expect(enterChoice({ text: 'll', results: null, recents })).toEqual({ wait: true });
  });

  it('keeps the name of the company it opens', () => {
    expect(press('microsoft', [{ symbol: 'MSFT', name: 'Microsoft Corporation' }])).toEqual({ symbol: 'MSFT', name: 'Microsoft Corporation' });
    expect(press('AAPL', APPLE)).toEqual({ symbol: 'AAPL', name: 'Apple Inc.' });
    expect(press('app', APPLE, 1)).toEqual({ symbol: 'APLE', name: 'Apple Hospitality REIT, Inc.' });
  });

  it('finds the exact ticker in the results', () => {
    expect(opens('aple', APPLE)).toBe('APLE');
    expect(opens('brk.b', [{ symbol: 'BRK-A', name: 'Berkshire' }, { symbol: 'BRK-B', name: 'Berkshire' }])).toBe('BRK-B');
  });

  it('finds a company by a whole word of its name', () => {
    expect(opens('apple', APPLE)).toBe('AAPL');
    expect(opens('3m', [{ symbol: 'MMM', name: '3M Company' }])).toBe('MMM');
    expect(opens('coca-cola', [{ symbol: 'KO', name: 'Coca-Cola Company (The)' }])).toBe('KO');
  });

  it('takes the better match when the text is one ticker and another company, and the ticker when it is in capitals', () => {
    expect(opens('ford', FORD)).toBe('F');
    expect(opens('ford', [...FORD].reverse())).toBe('FORD');
    expect(opens('FORD', FORD)).toBe('FORD');
  });

  it('never swaps a ticker for a different stock', () => {
    expect(opens('xyzq', [{ symbol: 'XYZ', name: 'Block, Inc.' }])).toBe('XYZQ');
    expect(opens('zzzzq', [])).toBe('ZZZZQ');
    expect(opens('app', APPLE)).toBe('APP'); // AppLovin, not the start of "Apple"
  });

  it('does nothing with an empty field or a name that nothing matches', () => {
    expect(press('   ')).toEqual({});
    expect(press('no such company', [])).toEqual({});
  });
});

describe('recent symbols', () => {
  const store = (text) => {
    const stored = new Map(text == null ? [] : [['pg:recent:v1', text]]);
    vi.stubGlobal('localStorage', { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) });
  };
  afterEach(() => vi.unstubAllGlobals());

  it('puts the latest first, once, and keeps a known name', () => {
    let list = addRecent([], { symbol: 'AAPL', name: 'Apple Inc.' });
    list = addRecent(list, { symbol: 'MSFT', name: null });
    list = addRecent(list, { symbol: 'AAPL', name: null });
    expect(list).toEqual([{ symbol: 'AAPL', name: 'Apple Inc.' }, { symbol: 'MSFT', name: null }]);
  });

  it('keeps the same list when nothing changes, and a limited number', () => {
    const list = [{ symbol: 'AAPL', name: 'Apple Inc.' }];
    expect(addRecent(list, { symbol: 'AAPL', name: 'Apple Inc.' })).toBe(list);
    const many = Array.from({ length: 30 }, (_, index) => `S${index}`).reduce((all, symbol) => addRecent(all, { symbol }), []);
    expect(many).toHaveLength(RECENT_LIMIT);
    expect(many[0].symbol).toBe('S29');
  });

  it('survives a reload and ignores anything it did not write', () => {
    store();
    saveRecents([{ symbol: 'RY.TO', name: 'Royal Bank of Canada' }]);
    expect(loadRecents()).toEqual([{ symbol: 'RY.TO', name: 'Royal Bank of Canada' }]);
    for (const text of ['not json', '{}', '[1, null, {"symbol": "not a ticker"}, {"symbol": 5}]']) {
      store(text);
      expect(loadRecents()).toEqual([]);
    }
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadRecents()).toEqual([]);
    expect(() => saveRecents([])).not.toThrow();
  });
});

describe('one share class, two spellings', () => {
  it('matches BRK.B with BRK-B and nothing else', () => {
    expect(sameSymbol('BRK.B', 'BRK-B')).toBe(true);
    expect(sameSymbol('brk-b', 'BRK.B')).toBe(true);
    expect(sameSymbol('BRK.A', 'BRK-B')).toBe(false);
    expect(sameSymbol('RY.TO', 'RY-TO')).toBe(false);
    expect(sameSymbol(null, undefined)).toBe(false);
  });
});
