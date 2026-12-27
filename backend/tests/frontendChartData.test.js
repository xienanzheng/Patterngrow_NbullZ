import { describe, expect, it } from 'vitest';
import {
  alignCompare,
  axisDecimals,
  barSummary,
  barTime,
  buildMarkers,
  chartHeight,
  chartPanes,
  chartTimes,
  describeView,
  forecastLine,
  formatBarTime,
  headlineCounts,
  indicatorSeries,
  labelDecimals,
  logicalToTime,
  moveView,
  timeToLogical,
  toBars,
  viewChange,
} from '../../frontend/src/utils/chartData.js';
import { calculateStochasticOscillator, calculateVWAP } from '../utils/indicators.js';
import { BandPrimitive, setScaleModes } from '../../frontend/src/utils/chartPrimitives.js';

const NEW_YORK = 'America/New_York';
const row = (date, close, extra = {}) => ({
  date, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000,
  datePrecision: 'timestamp', exchangeTimezone: NEW_YORK, ...extra,
});
// Consecutive calendar days are enough where the exact dates do not matter.
const days = (closes) => closes.map((close, index) => {
  const date = new Date(Date.UTC(2026, 0, 5 + index, 14, 30)).toISOString();
  return close == null ? { ...row(date, 1), open: null, high: null, low: null, close: null, volume: null } : row(date, close);
});

describe('chart bars', () => {
  it('uses the exchange date for daily and longer bars', () => {
    const history = [row('2026-12-23T14:30:00.000Z', 100), row('2026-12-24T14:30:00.000Z', 101)];
    expect(toBars(history, '1d')).toEqual([
      { time: '2026-12-23', open: 99, high: 102, low: 98, close: 100, volume: 1000 },
      { time: '2026-12-24', open: 100, high: 103, low: 99, close: 101, volume: 1000 },
    ]);
    for (const interval of ['1wk', '1mo']) expect(toBars(history, interval)[0].time).toBe('2026-12-23');
  });

  it('never shifts a date by a day', () => {
    // Sydney opens at 23:00 UTC the evening before; London summer months start at 23:00 UTC.
    expect(barTime(row('2026-12-23T23:00:00.000Z', 1, { exchangeTimezone: 'Australia/Sydney' }), '1d')).toBe('2026-12-24');
    expect(barTime(row('2026-06-30T23:00:00.000Z', 1, { exchangeTimezone: 'Europe/London' }), '1mo')).toBe('2026-07-01');
    // A provider that sends dates only: midnight UTC is still the same date.
    expect(barTime(row('2026-12-24T00:00:00.000Z', 1, { datePrecision: 'date' }), '1d')).toBe('2026-12-24');
    expect(barTime({ date: '2026-12-24' }, '1d')).toBe('2026-12-24');
    expect(barTime({ date: '2026-12-24T14:30:00.000Z' }, '1d')).toBe('2026-12-24');
  });

  it('uses UTC seconds for intraday bars', () => {
    expect(toBars([row('2026-12-24T14:30:00.000Z', 100)], '5m')[0].time).toBe(Date.UTC(2026, 11, 24, 14, 30) / 1000);
    expect(toBars([row('2026-12-24T14:30:00.000Z', 100)], '1h')[0].time).toBe(Date.UTC(2026, 11, 24, 14, 30) / 1000);
  });

  it('gives strictly ascending, unique times whatever order the rows come in', () => {
    const history = [
      row('2026-12-24T14:30:00.000Z', 103), row('2026-12-22T14:30:00.000Z', 101),
      row('2026-12-23T14:30:00.000Z', 102), row('2026-12-24T20:59:00.000Z', 104),
    ];
    const bars = toBars(history, '1d');
    expect(bars.map((bar) => bar.time)).toEqual(['2026-12-22', '2026-12-23', '2026-12-24']);
    expect(bars.at(-1).close).toBe(104); // the later row of the same day
    const intraday = toBars(history, '5m').map((bar) => bar.time);
    expect(intraday).toEqual([...new Set(intraday)].sort((a, b) => a - b));
  });

  it('keeps a real bar when an empty row repeats its date', () => {
    const empty = { ...row('2026-12-24T20:00:00.000Z', 1), close: null };
    expect(toBars([row('2026-12-24T14:30:00.000Z', 100), empty], '1d')[0].close).toBe(100);
  });

  it('turns a bar without a close into a gap', () => {
    for (const missing of [null, undefined, '', 'n/a', 0, Number.NaN]) {
      expect(toBars([row('2026-12-24T14:30:00.000Z', 100, { close: missing })], '1d')).toEqual([{ time: '2026-12-24' }]);
    }
  });

  it.each(['open', 'high', 'low'])('draws a bar without %s from its other prices, and does not claim to know it', (field) => {
    for (const missing of [null, undefined, '', 'n/a', 0, Number.NaN]) {
      const bars = toBars([row('2026-12-24T14:30:00.000Z', 100, { [field]: missing })], '1d');
      const drawn = { open: 99, high: 102, low: 98, ...{ open: { open: 100 }, high: { high: 100 }, low: { low: 99 } }[field] };
      expect(bars[0]).toMatchObject({ time: '2026-12-24', close: 100, ...drawn });
      expect(barSummary(bars, null)).toEqual({
        time: '2026-12-24', open: 99, high: 102, low: 98, close: 100, volume: 1000, [field]: null, changePercent: null,
      });
    }
  });

  it('works the indicators out from the prices there are, as the score does', () => {
    const history = days(Array.from({ length: 30 }, (_, i) => 100 + 5 * Math.sin(i)));
    history[20].high = null;
    const bars = toBars(history, '1d');
    const { percentK } = calculateStochasticOscillator(history);
    const expected = { vwap: calculateVWAP(history), stochasticK: percentK };
    for (const { id, points } of indicatorSeries(bars, ['vwap', 'stochastic']).filter((line) => line.id in expected)) {
      expect(points.map((point) => point.value)).toEqual(expected[id].filter((value) => value != null));
    }
  });

  it('draws every open and close inside its bar', () => {
    expect(toBars([row('2026-12-24T14:30:00.000Z', 14.25, { open: 13.5, high: 13.5, low: 13.5 })], '1d')[0])
      .toMatchObject({ open: 13.5, high: 14.25, low: 13.5, close: 14.25 });
  });

  it('keeps a bar without volume and never reads the volume as zero', () => {
    for (const missing of [null, undefined, '', -5]) {
      expect(toBars([row('2026-12-24T14:30:00.000Z', 100, { volume: missing })], '1d')[0]).toMatchObject({ close: 100, volume: null });
    }
    expect(toBars([row('2026-12-24T14:30:00.000Z', 100, { volume: 0 })], '1d')[0].volume).toBe(0);
  });

  it('drops rows without a readable date and accepts no history at all', () => {
    expect(toBars([row('soon', 100), row(null, 100)], '1d')).toEqual([]);
    expect(toBars(null, '1d')).toEqual([]);
    expect(toBars(undefined, '5m')).toEqual([]);
  });
});

describe('indicator lines', () => {
  it('starts the 20-bar average on the 20th bar', () => {
    const bars = toBars(days(Array.from({ length: 21 }, (_, index) => 100 + index)), '1d');
    const [sma] = indicatorSeries(bars, ['sma']);
    expect(sma).toMatchObject({ id: 'sma', label: 'SMA 20', pane: 'price' });
    expect(sma.points).toEqual([{ time: bars[19].time, value: 109.5 }, { time: bars[20].time, value: 110.5 }]);
  });

  it('skips a gap instead of reading it as a price of 0', () => {
    const closes = Array.from({ length: 30 }, () => 50);
    closes[12] = null;
    const bars = toBars(days(closes), '1d');
    for (const { points } of indicatorSeries(bars, ['sma', 'bollinger'])) {
      expect(points.length).toBeGreaterThan(0);
      expect(points.every((point) => point.value === 50 && point.time !== bars[12].time)).toBe(true);
    }
  });

  it('puts each oscillator in its own pane and gives the all-six vote no line', () => {
    const bars = toBars(days(Array.from({ length: 60 }, (_, index) => 100 + Math.sin(index) * 5)), '1d');
    const lines = indicatorSeries(bars, ['vwap', 'rsi', 'macd', 'stochastic', 'ensemble']);
    expect(lines.map((line) => [line.id, line.pane])).toEqual([
      ['vwap', 'price'], ['rsi', 'rsi'], ['macd', 'macd'], ['macdSignal', 'macd'],
      ['stochasticK', 'stochastic'], ['stochasticD', 'stochastic'],
    ]);
    expect(lines.flatMap((line) => line.points).every((point) => Number.isFinite(point.value))).toBe(true);
  });

  it('has no line to draw for a stock listed a few days ago', () => {
    const lines = indicatorSeries(toBars(days([10, 11, 12]), '1d'), ['sma', 'bollinger', 'rsi']);
    expect(lines.every((line) => line.points.length === 0)).toBe(true);
  });

  it('lists the lines from the top pane down, in whatever order they were chosen', () => {
    // The chart can only add a pane below the ones it has: MACD first ended up in the RSI pane.
    const bars = toBars(days(Array.from({ length: 60 }, (_, index) => 100 + index)), '1d');
    const chosen = ['stochastic', 'macd', 'rsi', 'vwap'];
    const panes = indicatorSeries(bars, chosen).map((line) => line.pane);
    expect([...new Set(panes)]).toEqual(chartPanes(chosen).map((pane) => pane.id).filter((id) => id !== 'volume'));
  });

  it('settles on the earlier bars and never draws them', () => {
    const rows = days(Array.from({ length: 60 }, (_, index) => 100 + index));
    const [warmup, bars] = [toBars(rows.slice(0, 40), '1d'), toBars(rows.slice(40), '1d')];
    expect(indicatorSeries(bars, ['sma'])[0].points).toHaveLength(1); // only the 20th of 20 bars
    const [sma] = indicatorSeries(bars, ['sma'], { warmup, interval: '1d' });
    expect(sma.points).toHaveLength(20);
    expect(sma.points[0]).toEqual({ time: bars[0].time, value: 130.5 }); // closes 121 to 140
    for (const line of indicatorSeries(bars, ['bollinger', 'rsi', 'macd', 'stochastic', 'vwap'], { warmup, interval: '1d' })) {
      expect(line.points.map((point) => point.time)).toEqual(bars.map((bar) => bar.time));
    }
  });

  it('names VWAP for what it is on each kind of chart', () => {
    const label = (interval) => indicatorSeries(toBars(days([1, 2]), '1d'), ['vwap'], { interval })[0].label;
    expect(['1d', '1wk', '1mo'].map(label)).toEqual(Array(3).fill('VWAP (14-bar rolling)'));
    expect(['5m', '15m'].map(label)).toEqual(['VWAP', 'VWAP']);
  });

  it('starts VWAP again with each exchange day on an intraday chart', () => {
    // Two 5-minute bars on the 23rd in Sydney and one on the 24th. In UTC the last two share a date.
    const at = (date, close) => row(date, close, { exchangeTimezone: 'Australia/Sydney' });
    const [first, second, third] = [at('2026-12-22T23:00:00.000Z', 100), at('2026-12-23T04:00:00.000Z', 106), at('2026-12-23T23:00:00.000Z', 130)];
    // A bar's typical price is (close + 2 + close - 2 + close) / 3, its close. Volumes are equal: (100 + 106) / 2 = 103.
    const [vwap] = indicatorSeries(toBars([second, third], '5m'), ['vwap'], { warmup: toBars([first], '5m'), interval: '5m' });
    expect(vwap.points.map((point) => point.value)).toEqual([103, 130]);
  });

  it('reserves height for the panes that will be shown', () => {
    expect(chartHeight(['sma', 'rsi', 'macd']) - chartHeight(['sma'])).toBe(2 * (chartHeight(['rsi']) - chartHeight([])));
    expect(chartHeight(['sma', 'bollinger'])).toBe(chartHeight([]));
  });
});

describe('forecast line', () => {
  const history = [row('2026-12-22T14:30:00.000Z', 100), row('2026-12-23T14:30:00.000Z', 102)];
  const bars = toBars(history, '1d');
  const points = [
    { date: '2026-12-24T14:30:00.000Z', value: 103, lower: 99, upper: 107, lower95: 90, upper95: 120 },
    { date: '2026-12-28T14:30:00.000Z', value: 104, lower: 98, upper: 110, lower95: 85, upper95: 130 },
  ];

  it('starts at the last close and carries the 80% band, not a wider one', () => {
    expect(forecastLine(points, { history, bars, interval: '1d' })).toEqual([
      { time: '2026-12-23', value: 102, lower: 102, upper: 102 },
      { time: '2026-12-24', value: 103, lower: 99, upper: 107 },
      { time: '2026-12-28', value: 104, lower: 98, upper: 110 },
    ]);
  });

  it('starts at the last bar that has a price', () => {
    const withGap = [...history, { ...row('2026-12-24T14:30:00.000Z', 1), close: null }];
    const line = forecastLine([points[1]], { history: withGap, bars: toBars(withGap, '1d'), interval: '1d' });
    expect(line.map((point) => point.time)).toEqual(['2026-12-23', '2026-12-28']);
  });

  it('accepts plain dates, as the second opinion sends them', () => {
    const line = forecastLine([{ date: '2026-12-24', value: 101 }], { history, bars, interval: '1d' });
    expect(line.at(-1)).toEqual({ time: '2026-12-24', value: 101, lower: null, upper: null });
  });

  it('drops points that are not after the last bar and points without a value', () => {
    const line = forecastLine(
      [{ date: '2026-12-23', value: 1 }, { date: '2026-12-24', value: null }, { date: '2026-12-28', value: 104 }],
      { history, bars, interval: '1d' },
    );
    expect(line.map((point) => point.time)).toEqual(['2026-12-23', '2026-12-28']);
  });

  it('is empty on intraday charts, without points and without prices', () => {
    expect(forecastLine(points, { history, bars: toBars(history, '5m'), interval: '5m' })).toEqual([]);
    expect(forecastLine(null, { history, bars, interval: '1d' })).toEqual([]);
    expect(forecastLine([], { history, bars, interval: '1d' })).toEqual([]);
    expect(forecastLine(points, { history: [], bars: [], interval: '1d' })).toEqual([]);
  });

  // Drawn from today's price, a forecast from before a fall would seem to predict a jump back.
  it('leaves from the price a saved forecast was made at, on the day it was made', () => {
    const rows = [...history, row('2026-12-24T14:30:00.000Z', 90)];
    const saved = [{ date: '2026-12-24', value: 103, lower: 99, upper: 107 }, { date: '2026-12-28', value: 104, lower: 98, upper: 110 }];
    expect(forecastLine(saved, { history: rows, bars: toBars(rows, '1d'), interval: '1d', made: { asOf: '2026-12-23', lastClose: 102.5 } })).toEqual([
      { time: '2026-12-23', value: 102.5, lower: 102.5, upper: 102.5 },
      { time: '2026-12-24', value: 103, lower: 99, upper: 107 },
      { time: '2026-12-28', value: 104, lower: 98, upper: 110 },
    ]);
  });

  it('adds no days to the past: on a weekly chart a saved forecast leaves from the week it was made in', () => {
    const weeks = [row('2026-12-14T14:30:00.000Z', 100), row('2026-12-21T14:30:00.000Z', 102)];
    const saved = ['2026-12-18', '2026-12-31'].map((date) => ({ date, value: 101 }));
    const line = forecastLine(saved, { history: weeks, bars: toBars(weeks, '1wk'), interval: '1wk', made: { asOf: '2026-12-17', lastClose: 99 } });
    expect(line.map(({ time, value }) => [time, value])).toEqual([['2026-12-14', 99], ['2026-12-31', 101]]);
  });

  it('is empty when the chart starts after the day a saved forecast was made', () => {
    expect(forecastLine(points, { history, bars, interval: '1d', made: { asOf: '2026-12-18', lastClose: 100 } })).toEqual([]);
  });

  it('widens the price scale by the visible part of the band only', () => {
    const band = new BandPrimitive({ color: '#fff' });
    const line = forecastLine(points, { history, bars, interval: '1d' });
    band.setPoints(line.map((point, index) => ({ ...point, logical: index + 1 })));
    expect(band.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 99, maxValue: 107 } });
    expect(band.autoscaleInfo(0, 3)).toEqual({ priceRange: { minValue: 98, maxValue: 110 } });
    expect(band.autoscaleInfo(0, 0)).toBeNull();
    band.setPoints([]);
    expect(band.autoscaleInfo(0, 3)).toBeNull();
  });
});

describe('time axis positions', () => {
  const daily = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  const weekly = ['2026-12-07', '2026-12-14', '2026-12-21'];
  const at = (iso) => Date.parse(iso) / 1000;
  const intraday = ['2026-12-23T14:30Z', '2026-12-23T14:35Z', '2026-12-24T14:30Z', '2026-12-24T14:35Z'].map(at);

  it('lists every time on the axis once, in order', () => {
    expect(chartTimes([{ time: '2026-12-23' }, { time: '2026-12-24' }], [{ time: '2026-12-24' }, { time: '2026-12-29' }], [{ time: '2026-12-28' }]))
      .toEqual(['2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29']);
  });

  it('puts an anchor on its own bar', () => {
    daily.forEach((time, index) => expect(timeToLogical(time, daily)).toBe(index));
    intraday.forEach((time, index) => expect(timeToLogical(time, intraday)).toBe(index));
  });

  it('puts an anchor on the bar that contains it when the bars are longer', () => {
    expect(timeToLogical('2026-12-16', weekly)).toBe(1);
    expect(timeToLogical(at('2026-12-23T18:00Z'), daily)).toBe(2);
    expect(timeToLogical(at('2026-12-24T18:00Z'), daily)).toBe(3); // also on the last bar
  });

  it('puts a day anchor on the first bar of that day when the bars are shorter', () => {
    expect(timeToLogical('2026-12-23', intraday)).toBe(0);
    expect(timeToLogical('2026-12-24', intraday)).toBe(2);
  });

  it('carries on past both ends, so lines keep their direction off screen', () => {
    expect(timeToLogical('2026-12-26', daily)).toBeCloseTo(5);
    expect(timeToLogical('2026-12-19', daily)).toBeCloseTo(-2);
    expect(logicalToTime(5, daily)).toBe('2026-12-26');
    expect(logicalToTime(-2, daily)).toBe('2026-12-19');
    expect(logicalToTime(2, daily)).toBe('2026-12-23');
    expect(timeToLogical(logicalToTime(7, intraday), intraday)).toBeCloseTo(7, 2);
  });

  it('copes with no bars and with one bar', () => {
    expect(timeToLogical('2026-12-24', [])).toBeNull();
    expect(logicalToTime(0, [])).toBeNull();
    expect(timeToLogical('2026-12-25', ['2026-12-24'])).toBe(1);
  });
});

describe('markers', () => {
  const bars = [
    { time: '2026-12-22', close: 1 }, { time: '2026-12-23' }, { time: '2026-12-24', close: 1 }, { time: '2026-12-28', close: 1 },
  ];
  const signals = [
    { time: '2026-12-22', signal: 'buy_strong' }, { time: '2026-12-24', signal: 'hold' }, { time: '2026-12-28', signal: 'sell_weak' },
  ];

  it('tells buy from sell by arrow and side, not only by colour', () => {
    const [buy, sell, ...rest] = buildMarkers({ signals, news: [], bars });
    expect(rest).toEqual([]);
    expect(buy).toMatchObject({ time: '2026-12-22', shape: 'arrowUp', position: 'belowBar' });
    expect(sell).toMatchObject({ time: '2026-12-28', shape: 'arrowDown', position: 'aboveBar' });
  });

  it('marks each day with headlines once, on the exchange date', () => {
    const news = [
      { publishedAt: '2026-12-29T01:00:00.000Z' }, // the evening of the 28th in New York
      { publishedAt: '2026-12-26T12:00:00.000Z' }, // Saturday: the last session before it
      { publishedAt: '2026-12-24T20:00:00.000Z' },
      { publishedAt: '2026-12-24T15:00:00.000Z' },
      { publishedAt: '2026-12-01T15:00:00.000Z' }, // before the first bar
      { publishedAt: 'yesterday' },
    ];
    expect([...headlineCounts(news, bars, NEW_YORK)]).toEqual([['2026-12-28', 1], ['2026-12-24', 3]]);
    const markers = buildMarkers({ signals: [], news, bars, timeZone: NEW_YORK });
    expect(markers.map((marker) => [marker.time, marker.shape])).toEqual([['2026-12-24', 'circle'], ['2026-12-28', 'circle']]);
  });

  it('puts headlines on the bar they were published in on weekly and intraday charts', () => {
    const news = [{ publishedAt: '2026-12-24T15:02:00.000Z' }];
    expect([...headlineCounts(news, [{ time: '2026-12-14', close: 1 }, { time: '2026-12-21', close: 1 }], NEW_YORK).keys()]).toEqual(['2026-12-21']);
    const fiveMinutes = ['2026-12-24T15:00Z', '2026-12-24T15:05Z'].map((iso) => ({ time: Date.parse(iso) / 1000, close: 1 }));
    expect([...headlineCounts(news, fiveMinutes, NEW_YORK).keys()]).toEqual([fiveMinutes[0].time]);
  });

  it('puts headlines from before the open on the first bar of that day', () => {
    const at = (iso) => ({ time: Date.parse(iso) / 1000, close: 1 });
    const bars = [at('2026-12-23T14:30Z'), at('2026-12-23T20:45Z'), at('2026-12-24T14:30Z'), at('2026-12-24T14:45Z')];
    const barFor = (publishedAt) => [...headlineCounts([{ publishedAt }], bars, NEW_YORK).keys()];
    expect(barFor('2026-12-24T11:00:00.000Z')).toEqual([bars[2].time]); // 6:00 in New York
    expect(barFor('2026-12-23T12:00:00.000Z')).toEqual([bars[0].time]);
    expect(barFor('2026-12-24T02:00:00.000Z')).toEqual([bars[1].time]); // the evening of the 23rd
  });

  it('leaves a headline from another day off an intraday chart', () => {
    const lastBar = [{ time: Date.parse('2026-12-24T18:00Z') / 1000, close: 1 }];
    const published = (publishedAt) => headlineCounts([{ publishedAt }], lastBar, NEW_YORK).size;
    expect(published('2026-12-24T22:00:00.000Z')).toBe(1); // after the close, same day
    expect(published('2026-12-25T04:30:00.000Z')).toBe(1); // still the 24th in New York
    expect(published('2026-12-26T15:00:00.000Z')).toBe(0);
  });

  it('returns both kinds in time order and nothing for missing input', () => {
    const markers = buildMarkers({ signals, news: [{ publishedAt: '2026-12-24T15:00:00.000Z' }], bars, timeZone: NEW_YORK });
    expect(markers.map((marker) => marker.time)).toEqual(['2026-12-22', '2026-12-24', '2026-12-28']);
    expect(buildMarkers({ signals: null, news: undefined, bars })).toEqual([]);
    expect(buildMarkers({ signals: [{ time: null, signal: 'buy_weak' }], news: [], bars })).toEqual([]);
    expect(buildMarkers({ signals, news: [{ publishedAt: '2026-12-24T15:00:00.000Z' }], bars: [] })).toEqual([]);
  });
});

describe('comparison', () => {
  const bars = toBars(days([100, 110, 120, 90]), '1d');

  it('lines the second symbol up with the bars on screen', () => {
    const other = days([50, null, 60, 55, 70]).slice(1);
    expect(alignCompare(other, bars, '1d')).toEqual([
      { time: bars[0].time }, { time: bars[1].time }, { time: bars[2].time, value: 60 }, { time: bars[3].time, value: 55 },
    ]);
  });

  it('measures the change from the first visible bar', () => {
    const closes = bars.map((bar) => ({ time: bar.time, value: bar.close }));
    expect(viewChange(closes, 0, 3)).toMatchObject({ first: 100, last: 90 });
    expect(viewChange(closes, 0, 3).percent).toBeCloseTo(-10);
    expect(viewChange(closes, 1, 2).percent).toBeCloseTo((120 / 110 - 1) * 100);
    expect(viewChange([{ time: 'a' }, { time: 'b', value: 5 }, { time: 'c', value: 10 }], 0, 2)).toMatchObject({ from: 'b', percent: 100 });
    expect(viewChange([{ time: 'a' }], 0, 0)).toBeNull();
    expect(viewChange([], 0, 5)).toBeNull();
  });
});

describe('legend', () => {
  const bars = toBars(days([100, null, 110, 99]), '1d');

  it('shows the latest bar when nothing is hovered', () => {
    expect(barSummary(bars, null)).toMatchObject({ time: bars[3].time, close: 99 });
    expect(barSummary(bars, null).changePercent).toBeCloseTo(-10);
  });

  it('measures the change from the bar directly before, and leaves it blank when that has no price', () => {
    expect(barSummary(bars, bars[2].time)).toMatchObject({ close: 110, changePercent: null });
  });

  it('measures it from the last price within a day, where a minute without a trade is no gap', () => {
    const minutes = [{ time: 1_000, close: 100 }, { time: 1_300 }, { time: 1_600, close: 110 }];
    expect(barSummary(minutes, null).changePercent).toBeCloseTo(10);
  });

  it('leaves the change blank on the first bar and everything blank on a gap or a future date', () => {
    expect(barSummary(bars, bars[0].time).changePercent).toBeNull();
    expect(barSummary(bars, bars[1].time)).toEqual({ time: bars[1].time, changePercent: null });
    expect(barSummary(bars, '2027-01-01')).toEqual({ time: '2027-01-01', changePercent: null });
    expect(barSummary([], null)).toBeNull();
  });

  it('writes dates without shifting them and intraday times in the exchange zone', () => {
    expect(formatBarTime('2026-12-24', { interval: '1d' })).toBe('Dec 24, 2026');
    expect(formatBarTime('2026-12-01', { interval: '1mo' })).toBe('Dec 2026');
    expect(formatBarTime(Date.UTC(2026, 11, 24, 15, 30) / 1000, { interval: '5m', timeZone: NEW_YORK })).toBe('Dec 24, 10:30 EST');
    expect(formatBarTime(Date.UTC(2026, 11, 24, 15, 30) / 1000, { interval: '5m' })).toBe('Dec 24, 15:30 UTC');
    expect(formatBarTime(Date.UTC(2026, 11, 24, 15, 30) / 1000, { interval: '5m', timeZone: 'Not/AZone' })).toBe('Dec 24, 15:30 UTC');
  });
});

describe('axis decimals', () => {
  it('follow the prices in view, not the oldest price of the whole history', () => {
    expect(axisDecimals(240, 257)).toBe(2);
    expect(axisDecimals(0.1, 257)).toBe(2); // was 4, so today's price read 257.2414
    expect(axisDecimals(0.42, 0.61)).toBe(4);
    expect(axisDecimals(0.00000812, 0.00000905)).toBe(9);
  });

  it('are enough to tell neighbouring labels apart when the view is narrow', () => {
    expect(axisDecimals(1.084, 1.0862)).toBe(4);
    expect(axisDecimals(-0.004, 0.006)).toBe(6);
    expect(axisDecimals(50, 50)).toBe(2); // one flat price
  });

  it('of an account are whole numbers unless it hardly moves', () => {
    expect(labelDecimals(9000, 21000)).toBe(0);
    expect(labelDecimals(9985, 10012)).toBe(0); // was 10K on every label
    expect(labelDecimals(9999.6, 10000.4)).toBe(2);
    expect(labelDecimals(10000, 10000)).toBe(0);
  });
});

describe('text summary of the visible range', () => {
  const bars = toBars(days([100, 120, 90, 110]), '1d');

  it('says what the chart shows', () => {
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 3 })).toBe(
      'AAPL, Jan 5, 2026 to Jan 8, 2026, 4 daily bars. The close went from 100.00 to 110.00 (+10.00%). High 122.00 on Jan 6, 2026, low 88.00 on Jan 7, 2026.',
    );
  });

  it('does not describe one bar as a change', () => {
    expect(describeView({ symbol: 'NEWCO', interval: '1d', bars, from: 0, to: 0 }))
      .toBe('NEWCO, Jan 5, 2026, 1 daily bar. Close 100.00, high 102.00, low 98.00.');
  });

  it('follows the zoom', () => {
    expect(describeView({ symbol: 'AAPL', interval: '1wk', bars, from: 2, to: 3 })).toMatch(/^AAPL, Jan 7, 2026 to Jan 8, 2026, 2 weekly bars\. .*90\.00 to 110\.00/);
  });

  // For the longest range the provider answers a request for months with quarters.
  it('does not claim monthly bars', () => {
    expect(describeView({ symbol: 'AAPL', interval: '1mo', bars, from: 0, to: 3 })).toMatch(/^AAPL, Jan 2026 to Jan 2026, 4 bars\./);
  });

  it('adds the 80% range where it ends, without a price in its middle, and the compared symbol', () => {
    const forecast = [{ time: '2026-01-08', value: 110, lower: 110, upper: 110 }, { time: '2026-01-09', value: 112, lower: 105, upper: 119 }];
    const compare = { symbol: 'MSFT', points: bars.map((bar, index) => ({ time: bar.time, value: 10 + index })) };
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 4, forecast }))
      .toMatch(/low 88\.00 on Jan 7, 2026\. 80% range on Jan 9, 2026: 105\.00 to 119\.00\.$/);
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 3, forecast })).not.toMatch(/80% range/); // not in view
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 4, forecast, secondOpinion: [{ time: '2026-01-09', value: 109, lower: 101, upper: 118 }] }))
      .toMatch(/119\.00\. Second opinion \(TimesFM\) for Jan 9, 2026: 109\.00, 80% range 101\.00 to 118\.00\.$/);
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 3, compare })).toMatch(/MSFT changed by \+30\.00%\.$/);
  });

  it('says so when the compared symbol starts later', () => {
    const compare = { symbol: 'NEWCO', points: bars.map((bar, index) => (index < 2 ? { time: bar.time } : { time: bar.time, value: index })) };
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 0, to: 3, compare }))
      .toMatch(/NEWCO changed by \+50\.00% since its first bar here, Jan 7, 2026\.$/);
  });

  it('says there are no prices when only blank space is in view', () => {
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars, from: 8, to: 12 })).toBe('AAPL: no prices in view.');
    expect(describeView({ symbol: 'AAPL', interval: '1d', bars: [], from: 0, to: 0 })).toBe('AAPL: no prices in view.');
  });
});

describe('keyboard zoom and pan', () => {
  const view = { from: 100, to: 200 };

  it('moves by a tenth of the view and zooms around its middle', () => {
    expect(moveView(view, 'ArrowLeft')).toEqual({ from: 90, to: 190 });
    expect(moveView(view, 'ArrowRight')).toEqual({ from: 110, to: 210 });
    expect(moveView(view, '+')).toEqual({ from: 110, to: 190 });
    expect(moveView(view, '-')).toEqual({ from: 87.5, to: 212.5 });
  });

  it('ignores other keys, a missing view, and zooming in past a few bars', () => {
    expect(moveView(view, 'a')).toBeNull();
    expect(moveView(null, '+')).toBeNull();
    expect(moveView({ from: 0, to: 4 }, '+')).toBeNull();
  });
});

describe('price scale of each pane', () => {
  // As in Lightweight Charts 5.4: options set on one pane's scale also become the
  // starting options of panes added later.
  const fakeChart = () => {
    const defaults = { mode: 'plain' };
    const pane = () => {
      const own = { ...defaults };
      return { mode: () => own.mode, priceScale: () => ({ applyOptions: (options) => { Object.assign(own, options); Object.assign(defaults, options); } }) };
    };
    const panes = [pane()];
    return {
      // A redraw keeps the price pane and builds the others again.
      redraw(count, price) {
        panes.splice(1, panes.length, ...Array.from({ length: count - 1 }, pane));
        setScaleModes(panes, { price, others: 'plain' });
        return panes.map((item) => item.mode());
      },
    };
  };

  it('is in percent for the price alone, however often the chart is redrawn', () => {
    const chart = fakeChart();
    expect(chart.redraw(4, 'percent')).toEqual(['percent', 'plain', 'plain', 'plain']);
    expect(chart.redraw(4, 'percent')).toEqual(['percent', 'plain', 'plain', 'plain']);
    expect(chart.redraw(5, 'percent')).toEqual(['percent', 'plain', 'plain', 'plain', 'plain']);
  });

  it('is back to plain numbers everywhere once the comparison is removed', () => {
    const chart = fakeChart();
    chart.redraw(2, 'percent');
    expect(chart.redraw(2, 'plain')).toEqual(['plain', 'plain']);
    expect(chart.redraw(3, 'plain')).toEqual(['plain', 'plain', 'plain']);
  });
});
