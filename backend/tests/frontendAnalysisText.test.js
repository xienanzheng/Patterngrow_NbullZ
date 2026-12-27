import { describe, expect, it } from 'vitest';
import { RECORDED_MODELS } from '../utils/accountability.js';
import { normalizeEnsembleWeights } from '../utils/backtesting.js';
import { computeConvictionScore } from '../utils/computeSignals.js';
import { EVALUATED_METHODS } from '../utils/predictions.js';
import {
  companyName, directionView, hasOwnWeights, modelDay, modelName, pricesFrom, recordCells, recordingText, scoreView, simulationView, trackRecord, whyBlank,
} from '../../frontend/src/utils/analysisText.js';

const conviction = (change = {}) => ({
  score: 0.3,
  label: 'Buy',
  contributions: { sma: 0.2, rsi: -0.2, macd: 0.2, bollinger: 0, stochastic: 0, adx: 0.1 },
  measurements: {
    close: 257.24, sma20: 250.1, rsiSmoothed3: 74.4, macdDivergence: 0.0021, bollingerUpper: 262, bollingerLower: 240,
    stochasticK14: 55.2, adx14: 31.2, plusDI: 28, minusDI: 14,
  },
  inputs: { validCloseCount: 252 },
  ...change,
});

describe('signal score in words', () => {
  it('says what pushed it up, what pushed it down and what did nothing', () => {
    const { up, down, neutral } = scoreView(conviction());
    expect(up).toEqual([
      { key: 'sma', text: 'Price is above its 20-day average', amount: 0.2 },
      { key: 'macd', text: 'MACD is above its signal line', amount: 0.2 },
      { key: 'adx', text: 'Strong trend upward (ADX 31.2)', amount: 0.1 },
    ]);
    expect(down).toEqual([{ key: 'rsi', text: 'RSI (3-day average) is high at 74.4 (over 70)', amount: -0.2 }]);
    expect(neutral.map((item) => item.text)).toEqual([
      'Price is inside its Bollinger bands', 'Stochastic is mid-range at 55.2 (20 to 80)',
    ]);
  });

  it('describes the opposite cases', () => {
    const { up, down } = scoreView(conviction({
      contributions: { sma: -0.2, rsi: 0.2, macd: -0.2, bollinger: 0.15, stochastic: 0.15, adx: -0.1 },
      measurements: {
        close: 90, sma20: 100, rsiSmoothed3: 24.2, macdDivergence: -1, bollingerUpper: 110, bollingerLower: 92,
        stochasticK14: 8, adx14: 40, plusDI: 10, minusDI: 30,
      },
    }));
    expect(up.map((item) => item.text)).toEqual([
      'RSI (3-day average) is low at 24.2 (under 30)', 'Price is below its lower Bollinger band', 'Stochastic is low at 8.0 (under 20)',
    ]);
    expect(down.map((item) => item.text)).toEqual([
      'Price is below its 20-day average', 'MACD is below its signal line', 'Strong trend downward (ADX 40.0)',
    ]);
  });

  it('says when an indicator could not be measured or found no trend', () => {
    const { neutral } = scoreView(conviction({ contributions: {}, measurements: {} }));
    expect(neutral).toHaveLength(6);
    expect(neutral[5].text).toBe('ADX is not available');
    expect(scoreView(conviction({ contributions: {}, measurements: { adx14: 18.04 } })).neutral[5].text)
      .toBe('No strong trend (ADX 18.0, under 25)');
  });

  it('never presents a withheld score as neutral', () => {
    const history = Array.from({ length: 12 }, (_, index) => ({ date: `2026-12-${10 + index}`, close: 30 + index }));
    expect(scoreView(computeConvictionScore(history))).toEqual({
      missing: 'Not enough history for a score. It needs 34 daily prices and this stock has 12.',
    });
    expect(scoreView({ insufficientData: true })).toEqual({ missing: 'Not enough history for a score.' });
    expect(scoreView(null)).toEqual({ missing: 'The score is not available.' });
  });

  it('explains every indicator of a real calculation, and the parts add up to the score', () => {
    const history = Array.from({ length: 120 }, (_, index) => {
      const close = 100 + 10 * Math.sin(index / 7) + index * 0.2;
      return { date: `day ${index}`, open: close, high: close + 1, low: close - 1, close, volume: 1000 };
    });
    const score = computeConvictionScore(history);
    const { up, down, neutral } = scoreView(score);
    expect(up.length + down.length + neutral.length).toBe(6);
    expect([...up, ...down].reduce((sum, item) => sum + item.amount, 0)).toBeCloseTo(score.score);
  });
});

describe('5-day direction', () => {
  it('compares its accuracy with always guessing the more common direction', () => {
    expect(directionView({ probUp: 0.62, accuracy: 0.55, testSamples: 58, baselineUpShare: 0.6, horizon: 5 })).toEqual({
      chance: '62% chance of a rise in the next 5 trading days.',
      record: 'On this stock it was right on 55% of 58 past days it had not seen. Always guessing "up" was right on 60%.',
    });
  });

  it('uses the share of falls when those were more common', () => {
    expect(directionView({ probUp: 0.4, accuracy: 0.7, testSamples: 58, baselineUpShare: 0.38, horizon: 5 }).record)
      .toBe('On this stock it was right on 70% of 58 past days it had not seen. Always guessing "down" was right on 62%.');
  });

  it('is withheld without a trained model or a number', () => {
    expect(directionView(null)).toBeNull();
    expect(directionView({ probUp: null, accuracy: 0.5, testSamples: 10, baselineUpShare: 0.5, horizon: 5 })).toBeNull();
  });
});

describe('track record of the forecast', () => {
  const row = (change = {}) => ({
    model: 'drift', snapshotDate: '2026-09-01', lastClose: 100, base: 104, lower: 90, upper: 120, actual: 110, inBand: true, directionHit: true, ...change,
  });

  it('counts only the chosen model, against 80% and the more common direction', () => {
    const rows = [
      row(), row({ actual: 130, inBand: false }), row({ actual: 95, directionHit: false }), row(),
      row({ model: 'ar', inBand: false, directionHit: false, actual: 50 }),
    ];
    const record = trackRecord({ rows }, 'drift');
    expect(record).toMatchObject({ graded: 4, inRange: 3, rangeGraded: 4, directionHits: 3, directionGraded: 4 });
    expect(record.text).toBe('4 earlier forecasts have reached their date. The price ended inside the 80% range in 3 of 4. The direction was right in 3 of 4; always guessing "up" was right in 3 of 4.');
  });

  it('says nothing of a direction for a forecast that has none', () => {
    const steady = row({ model: 'steady', base: 100, directionHit: null });
    expect(trackRecord({ rows: [steady, { ...steady, inBand: false, actual: 80 }, row()] }, 'steady').text)
      .toBe('2 earlier forecasts have reached their date. The price ended inside the 80% range in 1 of 2.');
  });

  it('warns when there are too few to judge, and handles one', () => {
    expect(trackRecord({ rows: [row()] }, 'drift').text)
      .toBe('1 earlier forecast has reached its date. The price ended inside the 80% range. The direction was right.');
    expect(trackRecord({ rows: [row()] }, 'drift').few).toBe(true);
    expect(trackRecord({ rows: Array.from({ length: 20 }, () => row()) }, 'drift').few).toBe(false);
  });

  it('leaves out what was not graded', () => {
    const record = trackRecord({ rows: [row({ inBand: null, directionHit: null, actual: 100 }), row()] }, 'drift');
    expect(record).toMatchObject({ graded: 2, inRange: 1, rangeGraded: 1, directionGraded: 1 });
  });

  it('tells no record yet from a record that could not be read', () => {
    const none = trackRecord({ rows: [], models: {} }, 'drift');
    expect(none.text).toBe('No earlier forecast of this kind has reached its date yet.');
    expect(none.unavailable).toBeUndefined();
    for (const answer of [{ rows: [], models: {}, note: 'The saved forecasts could not be read.' }, null]) {
      expect(trackRecord(answer, 'drift')).toMatchObject({ unavailable: true, graded: 0, text: 'The record of earlier forecasts is not available right now.' });
    }
  });
});

describe('a row of the forecast record', () => {
  it('gives the forecast price of an old method and whether its direction was right', () => {
    const old = { base: 104, lastClose: 100, directionHit: true };
    expect(recordCells(old, 'USD')).toEqual({ forecast: '$104.00', direction: 'Right' });
    expect(recordCells({ ...old, directionHit: false }, 'GBp')).toEqual({ forecast: 'GBp 104.00', direction: 'Wrong' });
    expect(recordCells({ ...old, directionHit: null }, 'USD').direction).toBe('--'); // the price did not move
  });

  it('never shows the last price as a forecast, or no direction call as a miss', () => {
    expect(recordCells({ base: 100, lastClose: 100, directionHit: null }, 'USD')).toEqual({ forecast: 'Range only', direction: 'No direction call' });
  });
});

describe('names of the forecasts in the record', () => {
  it('are readable for every name the server can send', () => {
    for (const id of RECORDED_MODELS) expect(modelName(id), id).toMatch(/^[A-Z].* /);
    expect(modelName('montecarlo')).toBe('Monte Carlo (old method)');
  });

  it('are the ones /evaluate uses for the methods it compares', () => {
    for (const [id, { label }] of Object.entries(EVALUATED_METHODS)) expect(modelName(id)).toBe(label);
  });

  it('are blank when the server did not know the name either', () => {
    expect(modelName(null)).toBe('--');
  });
});

describe('volume and risk', () => {
  it('says how many bars a blank figure needs, or what else is wrong', () => {
    const atr = { needs: 15, unit: 'session', gap: 'Some of the prices are missing.' };
    expect(whyBlank(null, { ...atr, has: 12 })).toBe('Needs 15 sessions.');
    expect(whyBlank(null, { ...atr, has: 15 })).toBe('Some of the prices are missing.');
    expect(whyBlank(undefined, { ...atr, unit: 'week', has: 0 })).toBe('Needs 15 weeks.');
    expect(whyBlank(0, { ...atr, has: 252 })).toBeNull();
  });
});

describe('simulated trading', () => {
  const day = (date) => ({ date, exchangeTimezone: 'America/New_York', close: 1 });
  const payload = (change = {}) => ({
    symbol: 'AAPL', interval: '1d', indicator: 'sma', history: Array.from({ length: 252 }, (_, index) => day(index ? '2026-12-24T14:30:00.000Z' : '2026-01-05T14:30:00.000Z')),
    simulation: [{ date: 'a', value: 10000 }], simulationSummary: { initialCapital: 10000, finalValue: 11240, totalReturn: 12.4, trades: 9, costsPaid: 31.2 }, ...change,
  });

  it('names the stock, the strategy and the dates', () => {
    expect(simulationView(payload())).toMatchObject({
      title: 'AAPL, 20-bar moving average, Jan 5, 2026 to Dec 24, 2026', finalValue: 11240, totalReturn: 12.4, trades: 9, missing: null,
    });
  });

  it('says so when the strategy never traded, instead of a return of 0%', () => {
    const quiet = payload({ simulationSummary: { initialCapital: 10000, finalValue: 10000, totalReturn: 0, trades: 0 } });
    expect(simulationView(quiet).missing).toBe('This strategy made no trade in this period.');
  });

  it('says when there are too few bars for the strategy to signal at all', () => {
    const short = payload({ indicator: 'ensemble', history: [day('2026-12-22T14:30:00.000Z'), day('2026-12-24T14:30:00.000Z')] });
    expect(simulationView(short).missing).toBe('Not enough history. This strategy needs at least 34 bars and there are 2.');
    // Earlier bars that are not on the chart count too.
    expect(simulationView({ ...short, warmup: Array(60).fill(day('2026-09-01T14:30:00.000Z')) }).missing).toBeNull();
  });

  it('has nothing to show for an answer without a simulation or for VWAP', () => {
    expect(simulationView(null)).toBeNull();
    expect(simulationView(payload({ simulation: [] }))).toBeNull();
    expect(simulationView(payload({ indicator: 'vwap' }))).toBeNull();
  });
});

describe('where the figures come from', () => {
  it('names the source and the last bar, in the exchange time zone', () => {
    const row = (date) => ({ date, close: 10, exchangeTimezone: 'America/New_York' });
    expect(pricesFrom({ dataSource: 'yahoo', interval: '1d', history: [row('2026-12-24T14:30:00.000Z')] }))
      .toBe('Prices from Yahoo Finance. Last bar: Dec 24, 2026.');
    expect(pricesFrom({ dataSource: 'twelvedata', interval: '5m', history: [row('2026-12-24T17:55:00.000Z'), { ...row('2026-12-24T18:00:00.000Z'), close: null }] }))
      .toBe('Prices from Twelve Data. Last bar: Dec 24, 12:55 EST.');
    expect(pricesFrom({ dataSource: 'yahoo', interval: '1d', history: [] })).toBe('');
  });

  it('keeps the exchange day of the last daily price', () => {
    // Sydney opens at 23:00 UTC of the day before.
    const history = [{ exchangeTimezone: 'Australia/Sydney', datePrecision: 'timestamp' }];
    expect(modelDay({ modelBasis: { asOf: '2026-12-23T23:00:00.000Z' }, history })).toBe('2026-12-24');
    expect(modelDay({ modelBasis: { asOf: '2026-12-24T00:00:00.000Z' }, history: [{ exchangeTimezone: 'America/New_York', datePrecision: 'date' }] })).toBe('2026-12-24');
    expect(modelDay({})).toBeNull();
    // The server names the day itself; the bars on the chart can be from another source, with other date rules.
    expect(modelDay({ modelBasis: { priceDate: '2026-12-23', asOf: '2026-12-23T23:00:00.000Z' }, history })).toBe('2026-12-23');
  });

  const recorded = (status) => recordingText({ forecast: [{ value: 1 }], recording: { forecast: { status } } });

  it('tells a signed-out visitor that saving needs sign-in', () => {
    expect(recorded('sign_in_required')).toMatch(/^Sign in to have forecasts saved/);
    expect(recorded('auth_unavailable')).toMatch(/could not be checked/);
    expect(recordingText({ forecast: [{ value: 1 }] })).toBe('It is not known whether this forecast was saved.');
  });

  it('gives the real cause when a forecast is not saved, and says nothing when there is none', () => {
    expect(recorded('not_eligible')).toBe('This forecast was not saved, because its year of daily prices is incomplete or came from the backup source.');
    expect(recordingText({ forecast: [], recording: { forecast: { status: 'not_eligible' } } })).toBeNull();
  });

  it('shows a company name only when there is one', () => {
    expect(companyName({ symbol: 'AAPL', metadata: { name: 'Apple Inc.' } })).toBe('Apple Inc.');
    expect(companyName({ symbol: 'AAPL', metadata: { name: 'AAPL' } })).toBeNull();
    const research = { metadata: { name: 'Apple' } };
    expect(companyName({ symbol: 'AAPL', metadata: null, research })).toBe('Apple');
    expect(companyName({ symbol: 'AAPL', metadata: { name: 'AAPL' }, research })).toBe('Apple');
    expect(companyName(null)).toBeNull();
  });
});

describe('the weights of a score', () => {
  it('are the reader\'s own when they differ from the standard ones after scaling', () => {
    const own = (weights) => hasOwnWeights({ normalizedWeights: normalizeEnsembleWeights(weights) });
    expect(own()).toBe(false);
    expect(own({ sma: 40, rsi: 40, macd: 40, bollinger: 30, stochastic: 30, adx: 20 })).toBe(false);
    expect(own({ sma: 25, rsi: 15, macd: 20, bollinger: 15, stochastic: 15, adx: 10 })).toBe(true);
    expect(hasOwnWeights({ insufficientData: true })).toBe(false);
    expect(hasOwnWeights(null ?? undefined)).toBe(false);
  });
});
