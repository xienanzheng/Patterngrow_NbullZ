import { describe, expect, it } from 'vitest';
import * as page from '../../frontend/src/lib/indicators.js';
import * as server from '../utils/indicators.js';

// Each bar is 2 wide and closes in the middle, so its typical price is its close.
const bar = (close, volume = 100) => ({
  open: close, high: close == null ? null : close + 1, low: close == null ? null : close - 1, close, volume,
});
const bars = (closes) => closes.map((close) => bar(close));
const flat = (length, close = 100) => Array(length).fill(close);
const firstReading = (series) => series.findIndex((value) => value != null);

// The site draws with one copy and scores with the other, so both have to pass.
describe.each([['server', server], ['page', page]])('indicators, %s copy', (_copy, lib) => {
  const {
    calculateBollingerBands, calculateMACD, calculateRSI, calculateSMA, calculateStochasticOscillator, calculateVWAP,
  } = lib;

  describe('RSI', () => {
    // 14 changes: seven of +2 and seven of -1. Average gain 1, average loss 0.5.
    const closes = [100];
    for (let i = 0; i < 7; i += 1) closes.push(closes.at(-1) + 2, closes.at(-1) + 1);

    it('is 100 x gain / (gain + loss)', () => {
      const rsi = calculateRSI(bars([...closes, closes.at(-1) + 3]));
      expect(firstReading(rsi)).toBe(14);
      expect(rsi[14]).toBeCloseTo((100 * 1) / 1.5, 9);
      // Then +3: gain (13 x 1 + 3) / 14 = 16/14, loss (13 x 0.5) / 14 = 6.5/14. 16 / 22.5 = 71.11%.
      expect(rsi[15]).toBeCloseTo(1600 / 22.5, 9);
    });

    it('is 100 without a loss, 0 without a gain and blank for a price that never moved', () => {
      expect(calculateRSI(bars(Array.from({ length: 20 }, (_, i) => 100 + i))).at(-1)).toBe(100);
      expect(calculateRSI(bars(Array.from({ length: 20 }, (_, i) => 100 - i))).at(-1)).toBe(0);
      expect(calculateRSI(bars(flat(40)))).toEqual(Array(40).fill(null));
    });

    it('measures the change over a gap from the last price before it', () => {
      const full = calculateRSI(bars(closes));
      for (let gap = 1; gap <= closes.length; gap += 1) {
        const rsi = calculateRSI(bars([...closes.slice(0, gap), null, ...closes.slice(gap)]));
        expect(rsi[gap]).toBe(rsi[gap - 1]); // the blank bar repeats the reading before it
        expect(rsi.at(-1), `gap at ${gap}`).toBeCloseTo(full.at(-1), 9);
      }
    });
  });

  describe('MACD', () => {
    it('starts at bar 26 and its signal line at bar 34', () => {
      // 33 bars at 100, then 113. EMA 12 moves by 13 x 2/13 = 2, EMA 26 by 13 x 2/27 = 26/27.
      // MACD = 2 - 26/27 = 28/27. The signal line was 0 and moves by 2/10 of that.
      const { macd, signal } = calculateMACD(bars([...flat(33), 113]));
      expect([firstReading(macd), firstReading(signal)]).toEqual([25, 33]);
      expect(macd[32]).toBe(0);
      expect(macd[33]).toBeCloseTo(28 / 27, 9);
      expect(signal[33]).toBeCloseTo(28 / 135, 9);
    });

    it('waits for 26 prices, not 26 rows, and repeats itself on a blank bar', () => {
      const { macd } = calculateMACD(bars([...flat(10), null, ...flat(15), 113, null]));
      expect(firstReading(macd)).toBe(26);
      expect(macd[26]).toBeCloseTo(28 / 27, 9);
      expect(macd[27]).toBe(macd[26]);
    });
  });

  describe('stochastic', () => {
    const inRange = (close) => ({ ...bar(close), high: 110, low: 90 });

    it('starts %K at bar 14 and %D, the average of three, at bar 16', () => {
      // 100, 105 and 110 are 50%, 75% and 100% of the way from 90 to 110. Their average is 75%.
      const { percentK, percentD } = calculateStochasticOscillator([...flat(13), 100, 105, 110].map(inRange));
      expect([firstReading(percentK), firstReading(percentD)]).toEqual([13, 15]);
      expect(percentK.slice(13)).toEqual([50, 75, 100]);
      expect(percentD[15]).toBeCloseTo(75, 9);
    });

    it('is blank when the price has no range', () => {
      const { percentK, percentD } = calculateStochasticOscillator(flat(20).map((close) => ({ high: close, low: close, close })));
      expect(percentK).toEqual(Array(20).fill(null));
      expect(percentD).toEqual(Array(20).fill(null));
    });

    it('leaves out a missing high or low and has no reading without a close', () => {
      const points = flat(20).map(inRange);
      points[15] = { ...points[15], high: null, low: null };
      points[17] = { ...points[17], close: null };
      const { percentK, percentD } = calculateStochasticOscillator(points);
      expect(percentK.slice(13)).toEqual([50, 50, 50, 50, null, 50, 50]);
      expect(percentD.slice(15)).toEqual([50, 50, null, null, null]);
    });
  });

  it('leaves a missing close out of the average and the bands', () => {
    const points = bars([...flat(10), null, ...flat(9)]);
    expect(calculateSMA(points)[19]).toBe(100);
    const { upper, lower } = calculateBollingerBands(points);
    expect([upper[19], lower[19]]).toEqual([100, 100]);
  });

  describe('VWAP', () => {
    it('is a 14-bar rolling average on daily and longer bars', () => {
      const vwap = calculateVWAP([...flat(13, 10).map((close) => bar(close)), bar(24), bar(24, 300)]);
      expect(firstReading(vwap)).toBe(13);
      expect(vwap[13]).toBeCloseTo(11, 9); // (13 x 10 + 24) / 14
      // 12 bars at 10 and one at 24 with 100 each, one at 24 with 300: (12000 + 2400 + 7200) / 1600.
      expect(vwap[14]).toBeCloseTo(13.5, 9);
    });

    it('starts again with each session on intraday bars', () => {
      const points = [bar(10, 100), bar(20, 300), bar(15, null), bar(30, 50), bar(40, 50), bar(null, 80)];
      const sessions = ['2026-12-23', '2026-12-23', '2026-12-23', '2026-12-24', '2026-12-24', '2026-12-24'];
      // Day one: 10, then (1000 + 6000) / 400 = 17.5. Day two: 30, then (1500 + 2000) / 100 = 35.
      // A bar without a volume or a price adds nothing.
      expect(calculateVWAP(points, sessions)).toEqual([10, 17.5, 17.5, 30, 35, 35]);
    });

    it('is blank while nothing has traded', () => {
      expect(calculateVWAP([bar(10, 0), bar(10, 100)], ['a', 'a'])).toEqual([null, 10]);
      expect(calculateVWAP([bar(10, 100), bar(10, 0)], ['a', 'b'])).toEqual([10, null]);
      expect(calculateVWAP(flat(20).map((close) => bar(close, 0)))).toEqual(Array(20).fill(null));
    });
  });
});

it('both copies give the same readings on data with holes', () => {
  const points = Array.from({ length: 120 }, (_, i) => bar(100 + Math.sin(i / 5) * 9 + (i * 7919 % 13) / 5, 1000 + (i % 7) * 50));
  points[3].close = null;
  points[13].close = null;
  points[40] = { open: null, high: null, low: null, close: null, volume: null };
  points[60].high = null;
  points[61].low = null;
  points[70].open = 0;
  points[80].volume = 0;
  points[119].close = null;
  const sessions = points.map((_, i) => Math.floor(i / 20));
  for (const name of Object.keys(page)) {
    for (const args of [[points], [points.slice(0, 30)], [[]], ...(name === 'calculateVWAP' ? [[points, sessions]] : [])]) {
      expect(page[name](...args), name).toEqual(server[name](...args));
    }
  }
  expect(Object.keys(page)).toContain('calculateVWAP');
});
