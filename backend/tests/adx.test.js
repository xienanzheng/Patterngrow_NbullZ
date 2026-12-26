import { describe, expect, it } from 'vitest';
import { calculateADX } from '../utils/indicators.js';

// Each bar is 2 wide and closes in the middle.
const bar = (middle) => ({ high: middle + 1, low: middle - 1, close: middle });

describe('calculateADX', () => {
  it('uses Wilder smoothing, checked by hand over 14 periods', () => {
    // Bars 1 to 27 each rise by 1: true range 2, +DM 1, -DM 0. Bar 28 falls by 3: true range 4, +DM 0, -DM 3.
    const points = [...Array.from({ length: 28 }, (_, i) => bar(100 + i)), bar(124)];
    const { adx, plusDI, minusDI } = calculateADX(points);

    // The first averages need 14 true ranges, the first ADX 14 readings after that.
    expect(plusDI.findIndex((value) => value != null)).toBe(14);
    expect(plusDI[14]).toBeCloseTo(50, 10); // 1 / 2
    expect(minusDI[14]).toBeCloseTo(0, 10);
    expect(adx.findIndex((value) => value != null)).toBe(27);
    expect(adx[27]).toBeCloseTo(100, 10);

    // Bar 28: range (13 x 2 + 4) / 14 = 30/14, +DM 13/14, -DM 3/14.
    expect(plusDI[28]).toBeCloseTo((100 * 13) / 30, 10);
    expect(minusDI[28]).toBeCloseTo(10, 10); // 3 / 30
    // DX = (13 - 3) / (13 + 3) = 62.5, so ADX = (13 x 100 + 62.5) / 14.
    expect(adx[28]).toBeCloseTo(1362.5 / 14, 10);
  });

  it('carries the last reading over a missing bar without counting it', () => {
    const points = Array.from({ length: 28 }, (_, i) => bar(100 + i));
    points.push({ high: null, low: null, close: null });
    const { adx, plusDI, minusDI } = calculateADX(points);
    expect([adx[28], plusDI[28], minusDI[28]]).toEqual([adx[27], plusDI[27], minusDI[27]]);
  });

  it.each([
    ['no bars', []],
    ['one bar', [bar(100)]],
    ['fewer bars than one period', Array.from({ length: 10 }, (_, i) => bar(100 + i))],
    ['a price that never moves', Array.from({ length: 60 }, () => ({ high: 100, low: 100, close: 100 }))],
  ])('stays blank on %s', (_label, points) => {
    const { adx, plusDI, minusDI } = calculateADX(points);
    for (const series of [adx, plusDI, minusDI]) expect(series).toEqual(points.map(() => null));
  });
});
