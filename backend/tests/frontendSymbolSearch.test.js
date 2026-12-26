import { afterEach, describe, expect, it, vi } from 'vitest';
import { addRecent, enterChoice, loadRecents, RECENT_LIMIT, sameSymbol, saveRecents } from '../../frontend/src/utils/symbolSearch.js';

const APPLE = [{ symbol: 'AAPL', name: 'Apple Inc.' }, { symbol: 'APLE', name: 'Apple Hospitality REIT, Inc.' }];

describe('Enter in the search field', () => {
  const press = (text, results = null, active = -1) => enterChoice({ text, results, active });

  it('opens a ticker without waiting for results', () => {
    expect(press('aapl')).toEqual({ symbol: 'AAPL' });
    expect(press(' brk.b ')).toEqual({ symbol: 'BRK-B' });
    expect(press('^gspc')).toEqual({ symbol: '^GSPC' });
    expect(press('BTC-USD')).toEqual({ symbol: 'BTC-USD' });
    expect(press('RY.TO')).toEqual({ symbol: 'RY.TO' });
  });

  it('waits for results when the text is a name, then takes the first', () => {
    expect(press('berkshire hathaway')).toEqual({ wait: true });
    expect(press('microsoft')).toEqual({ wait: true });
    expect(press('microsoft', [{ symbol: 'MSFT', name: 'Microsoft Corporation' }])).toEqual({ symbol: 'MSFT' });
  });

  it('takes the marked option first, then an exact ticker', () => {
    expect(press('app', APPLE, 1)).toEqual({ symbol: 'APLE' });
    expect(press('aple', APPLE)).toEqual({ symbol: 'APLE' });
    expect(press('brk.b', [{ symbol: 'BRK-A', name: 'Berkshire' }, { symbol: 'BRK-B', name: 'Berkshire' }])).toEqual({ symbol: 'BRK-B' });
  });

  it('reads a short name as a name once its company is in the results', () => {
    expect(press('apple', APPLE)).toEqual({ symbol: 'AAPL' });
  });

  it('never swaps a ticker for a different stock', () => {
    expect(press('xyzq', [{ symbol: 'XYZ', name: 'Block, Inc.' }])).toEqual({ symbol: 'XYZQ' });
    expect(press('zzzzq', [])).toEqual({ symbol: 'ZZZZQ' });
    expect(press('app', APPLE)).toEqual({ symbol: 'APP' }); // AppLovin, not the start of "Apple"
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
