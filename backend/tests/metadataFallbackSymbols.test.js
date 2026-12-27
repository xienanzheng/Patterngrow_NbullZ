import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const symbols = JSON.parse(readFileSync(new URL('../data/metadata-fallback.json', import.meta.url), 'utf8')).map((row) => row.symbol);

describe('the stored company list', () => {
  it('names funds by the ticker that has prices, once each', () => {
    expect(symbols).toEqual(expect.arrayContaining(['SPY', 'QQQ']));
    expect(symbols.filter((symbol) => symbol.startsWith('^'))).toEqual([]);
    expect(new Set(symbols).size).toBe(symbols.length);
  });
});
