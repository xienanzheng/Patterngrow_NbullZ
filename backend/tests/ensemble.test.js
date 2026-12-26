import { describe, expect, it } from 'vitest';
import {
  backtestStrategy,
  computeEnsembleScoreSeries,
  DEFAULT_ENSEMBLE_WEIGHTS,
  ensembleVotes,
  normalizeEnsembleWeights,
} from '../utils/backtesting.js';
import { computeConvictionScore } from '../utils/computeSignals.js';

const mk = (closes) => closes.map((c, i) => ({
  date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(),
  close: c, high: c * 1.01, low: c * 0.99, open: c, volume: 1_000_000,
}));

describe('normalizeEnsembleWeights', () => {
  it('normalizes to sum 1 and drops negatives', () => {
    const w = normalizeEnsembleWeights({ sma: 2, rsi: 2, macd: -5, bollinger: 0, stochastic: 0, adx: 0 });
    expect(w.sma).toBeCloseTo(0.5, 6);
    expect(w.rsi).toBeCloseTo(0.5, 6);
    expect(w.macd).toBe(0);
  });

  it('falls back to defaults on null input', () => {
    const expected = normalizeEnsembleWeights(DEFAULT_ENSEMBLE_WEIGHTS);
    expect(normalizeEnsembleWeights(null)).toEqual(expected);
    expect(normalizeEnsembleWeights()).toEqual(expected);
    expect(normalizeEnsembleWeights({})).toEqual(expected);
    expect(normalizeEnsembleWeights({ sma: 0, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 })).toEqual(expected);
  });

  it('partial overrides keep the other indicators at default weight', () => {
    const w = normalizeEnsembleWeights({ sma: 0.5 });
    // sma boosted, but the other five must stay in the mix (not zeroed).
    expect(w.rsi).toBeGreaterThan(0);
    expect(w.adx).toBeGreaterThan(0);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(w.sma).toBeGreaterThan(w.rsi);
  });

  it('non-numeric values zero that key only', () => {
    const w = normalizeEnsembleWeights({ sma: 'x' });
    expect(w.sma).toBe(0);
    expect(w.rsi).toBeCloseTo(0.25, 6); // 0.2 / 0.8
  });
});

describe('ensemble strategy', () => {
  it('score series stays within [-1, 1] and emits crossing signals', () => {
    // Downtrend then sharp uptrend: the score should cross the +0.3 line somewhere.
    const closes = [
      ...Array.from({ length: 60 }, (_, i) => 200 - i),
      ...Array.from({ length: 60 }, (_, i) => 140 + i * 2),
    ];
    const points = mk(closes);
    const score = computeEnsembleScoreSeries(points);
    score.forEach((s) => {
      expect(s).toBeGreaterThanOrEqual(-1);
      expect(s).toBeLessThanOrEqual(1);
    });
    const { signals } = backtestStrategy(points, 'ensemble');
    expect(signals.some((s) => s.numericSignal === 1)).toBe(true);
  });

  it('does not fire during indicator warm-up', () => {
    // Steep monotone trend: previously the warm-up bars alone crossed ±0.3.
    const points = mk(Array.from({ length: 40 }, (_, i) => 100 + i * 2));
    const score = computeEnsembleScoreSeries(points);
    for (let i = 0; i < 30; i += 1) expect(score[i]).toBe(0);
    const { signals } = backtestStrategy(points, 'ensemble');
    signals.slice(0, 30).forEach((s) => expect(s.numericSignal).toBe(0));
  });

  it('custom weights change the conviction score', () => {
    // Uptrending series: SMA vote is +1, RSI vote is 0 or -1.
    const points = mk(Array.from({ length: 80 }, (_, i) => 100 + i));
    const smaOnly = computeConvictionScore(points, { sma: 1, rsi: 0, macd: 0, bollinger: 0, stochastic: 0, adx: 0 });
    const defaults = computeConvictionScore(points);
    expect(smaOnly.score).toBe(1);
    expect(smaOnly.score).not.toBe(defaults.score);
  });

  it('gives every bar the score computeConvictionScore gives a history ending there', () => {
    // A wave with a flat stretch, so that every vote changes and some are level.
    const points = mk(Array.from({ length: 160 }, (_, i) => (i > 90 && i < 125 ? 100.1 : 100 + Math.sin(i / 7) * 10 + i * 0.2)));
    const series = computeEnsembleScoreSeries(points);
    expect(series).toEqual(points.map((_, i) => computeConvictionScore(points.slice(0, i + 1)).score));
    expect(new Set(series).size).toBeGreaterThan(5);
  });

  it('casts no vote for a strong trend without a direction', () => {
    expect(ensembleVotes({ adx14: 40, plusDI: 20, minusDI: 20 }).adx).toBe(0);
    expect(ensembleVotes({ adx14: 40, plusDI: 20, minusDI: 15 }).adx).toBe(1);
    expect(ensembleVotes({ adx14: 24.9, plusDI: 20, minusDI: 15 }).adx).toBe(0);
  });

  it('uses identical normalized defaults and arithmetic precision across both calculation paths', () => {
    const points = mk(Array.from({ length: 40 }, (_, i) => 100 + i));
    const omitted = computeEnsembleScoreSeries(points);
    const explicit = computeEnsembleScoreSeries(points, { ...DEFAULT_ENSEMBLE_WEIGHTS });
    expect(explicit).toEqual(omitted);
    expect(omitted.at(-1)).toBe(0.15);
    expect(omitted.at(-1)).toBe(computeConvictionScore(points).score);
    expect(backtestStrategy(points, 'ensemble')).toEqual(backtestStrategy(points, 'ensemble', { weights: DEFAULT_ENSEMBLE_WEIGHTS }));
  });

  it.each([0.6, 0.35, 0.15, -0.15, -0.35, -0.6, 0.3499])('returns the same precise latest score at %s with custom weights', (target) => {
    const points = mk(Array.from({ length: 40 }, (_, i) => 100 + i));
    const weights = {
      sma: Math.max(target, 0), rsi: Math.max(-target, 0),
      bollinger: 1 - Math.abs(target), macd: 0, stochastic: 0, adx: 0,
    };
    const score = computeEnsembleScoreSeries(points, weights).at(-1);
    expect(score).toBe(target);
    expect(score).toBe(computeConvictionScore(points, weights).score);
  });
});
