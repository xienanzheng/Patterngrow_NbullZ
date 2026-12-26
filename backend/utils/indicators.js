// Technical indicators for the score, signals and text. frontend/src/lib/indicators.js holds the ones
// the chart draws, with the same code; tests/indicators.test.js checks that both give the same readings.

const toNumber = (value) => {
  // Number(null) === 0, which would silently turn data gaps into price 0
  // and poison every window that touches them.
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const getClose = (row) => toNumber(row.close);
const getHigh = (row) => toNumber(row.high);
const getLow = (row) => toNumber(row.low);
const getVolume = (row) => toNumber(row.volume);

export const ema = (values, period) => {
  const multiplier = 2 / (period + 1);
  const result = new Array(values.length).fill(null);
  let previous = null;

  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value == null) {
      result[i] = previous;
      continue;
    }
    if (previous == null) {
      previous = value;
    } else {
      previous = (value - previous) * multiplier + previous;
    }
    result[i] = previous;
  }

  return result;
};

// Wilder's average: the first value is the plain mean of `period` readings, and each later
// reading moves it by 1/period. A gap repeats the last value and is not counted.
const wilderAverage = (values, period) => {
  const result = new Array(values.length).fill(null);
  let count = 0;
  let sum = 0;
  let average = null;

  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value != null) {
      count += 1;
      if (count <= period) {
        sum += value;
        if (count === period) average = sum / period;
      } else {
        average += (value - average) / period;
      }
    }
    result[i] = average;
  }

  return result;
};

const rolling = (values, window, reducer) => {
  const result = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i += 1) {
    if (i + 1 < window) continue;
    const slice = values.slice(i + 1 - window, i + 1);
    result[i] = reducer(slice, i);
  }
  return result;
};

// Puts a series worked out from the prices alone back on every row. A row without a price
// repeats the reading before it.
const overGaps = (series, prices) => {
  let used = 0;
  return prices.map((price) => {
    if (price != null) used += 1;
    return used ? series[used - 1] : null;
  });
};

export const calculateSMA = (points, window = 20) => {
  const closes = points.map(getClose);
  // Null closes are excluded from the mean rather than coerced to 0,
  // which would otherwise distort the average and emit spurious signals.
  return rolling(closes, window, (slice) => {
    const valid = slice.filter((value) => value != null);
    if (!valid.length) return null;
    return valid.reduce((acc, value) => acc + value, 0) / valid.length;
  });
};

export const calculateRSI = (points, window = 14) => {
  const closes = points.map(getClose);
  const prices = closes.filter((close) => close != null);
  let gainAvg = 0;
  let lossAvg = 0;

  const rsi = prices.map((price, i) => {
    if (i === 0) return null;
    const change = price - prices[i - 1];
    // Wilder: the plain average of the first `window` changes, then each moves it by 1/window.
    const weight = Math.min(i, window);
    gainAvg += (Math.max(change, 0) - gainAvg) / weight;
    lossAvg += (Math.max(-change, 0) - lossAvg) / weight;
    // A price that has never moved has neither gains nor losses to compare.
    return i < window || gainAvg + lossAvg === 0 ? null : 100 * (gainAvg / (gainAvg + lossAvg));
  });
  return overGaps(rsi, closes);
};

export const calculateMACD = (points, shortWindow = 12, longWindow = 26, signalWindow = 9) => {
  const closes = points.map(getClose);
  const prices = closes.filter((close) => close != null);
  const expShort = ema(prices, shortWindow);
  const expLong = ema(prices, longWindow);
  // Blank until each average has seen as many bars as its name says.
  const macd = prices.map((_, i) => (i + 1 < longWindow ? null : expShort[i] - expLong[i]));
  const signal = ema(macd, signalWindow).map((value, i) => (i + 1 < longWindow + signalWindow - 1 ? null : value));
  return { macd: overGaps(macd, closes), signal: overGaps(signal, closes) };
};

export const calculateBollingerBands = (points, window = 20, numStdDev = 2) => {
  const closes = points.map(getClose);
  const sma = calculateSMA(points, window);
  const upper = new Array(points.length).fill(null);
  const lower = new Array(points.length).fill(null);

  for (let i = 0; i < closes.length; i += 1) {
    if (i + 1 < window || sma[i] == null) continue;
    const slice = closes.slice(i + 1 - window, i + 1).filter((close) => close != null);
    if (!slice.length) continue;
    const mean = sma[i];
    const variance = slice.reduce((acc, close) => acc + (close - mean) ** 2, 0) / slice.length;
    const stdDev = Math.sqrt(variance);
    upper[i] = mean + stdDev * numStdDev;
    lower[i] = mean - stdDev * numStdDev;
  }

  return { middle: sma, upper, lower };
};

export const calculateStochasticOscillator = (points, kWindow = 14, dWindow = 3) => {
  const highs = points.map(getHigh);
  const lows = points.map(getLow);
  const closes = points.map(getClose);

  const percentK = new Array(points.length).fill(null);
  for (let i = 0; i < points.length; i += 1) {
    if (i + 1 < kWindow) continue;
    const windowHighs = highs.slice(i + 1 - kWindow, i + 1).filter((v) => v != null);
    const windowLows = lows.slice(i + 1 - kWindow, i + 1).filter((v) => v != null);
    const close = closes[i];
    if (!windowHighs.length || !windowLows.length || close == null) continue;
    const rangeHigh = Math.max(...windowHighs);
    const rangeLow = Math.min(...windowLows);
    if (rangeHigh === rangeLow) continue; // no range to be high or low in
    percentK[i] = ((close - rangeLow) / (rangeHigh - rangeLow)) * 100;
  }

  const percentD = rolling(percentK, dWindow, (slice) => (
    slice.includes(null) ? null : slice.reduce((acc, value) => acc + value, 0) / slice.length
  ));
  return { percentK, percentD };
};

/**
 * Volume-weighted average price. Intraday bars give `sessions`, the exchange day of each bar, and
 * the average starts again with every session. Without it the bars are days or longer, where no
 * single session exists, and it is a rolling average of `window` bars.
 */
export const calculateVWAP = (points, sessions = null, window = 14) => {
  const trades = points.map((row) => {
    const [volume, high, low, close] = [getVolume(row), getHigh(row), getLow(row), getClose(row)];
    if (!volume || high == null || low == null || close == null) return { volume: 0, amount: 0 };
    return { volume, amount: ((high + low + close) / 3) * volume };
  });
  const average = (slice) => {
    const volume = slice.reduce((sum, trade) => sum + trade.volume, 0);
    return volume > 0 ? slice.reduce((sum, trade) => sum + trade.amount, 0) / volume : null;
  };
  if (!sessions) return rolling(trades, window, average);

  let start = 0;
  return trades.map((_, i) => {
    if (sessions[i] !== sessions[start]) start = i;
    return average(trades.slice(start, i + 1));
  });
};

export const calculateADX = (points, period = 14) => {
  const length = points.length;
  const dx = new Array(length).fill(null);
  const plusDI = new Array(length).fill(null);
  const minusDI = new Array(length).fill(null);

  const trList = new Array(length).fill(null);
  const plusDMList = new Array(length).fill(null);
  const minusDMList = new Array(length).fill(null);

  for (let i = 1; i < length; i += 1) {
    const high = getHigh(points[i]);
    const low = getLow(points[i]);
    const prevClose = getClose(points[i - 1]);
    const prevHigh = getHigh(points[i - 1]);
    const prevLow = getLow(points[i - 1]);
    if (high == null || low == null || prevClose == null || prevHigh == null || prevLow == null) continue;

    const upMove = high - prevHigh;
    const downMove = prevLow - low;

    const plusDM = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDM = downMove > upMove && downMove > 0 ? downMove : 0;

    const tr1 = high - low;
    const tr2 = Math.abs(high - prevClose);
    const tr3 = Math.abs(low - prevClose);
    const trueRange = Math.max(tr1, tr2, tr3);

    plusDMList[i] = plusDM;
    minusDMList[i] = minusDM;
    trList[i] = trueRange;
  }

  const smoothedTR = wilderAverage(trList, period);
  const smoothedPlusDM = wilderAverage(plusDMList, period);
  const smoothedMinusDM = wilderAverage(minusDMList, period);

  for (let i = 0; i < length; i += 1) {
    const trueRange = smoothedTR[i];
    if (!trueRange) continue;
    const pDI = (smoothedPlusDM[i] / trueRange) * 100;
    const mDI = (smoothedMinusDM[i] / trueRange) * 100;
    plusDI[i] = pDI;
    minusDI[i] = mDI;
    if (trList[i] != null) dx[i] = Math.abs(pDI - mDI) / (pDI + mDI || 1) * 100;
  }

  return { adx: wilderAverage(dx, period), plusDI, minusDI };
};

export const calculateBollingerBandwidth = (points, window = 20, numStdDev = 2) => {
  const { upper, lower, middle } = calculateBollingerBands(points, window, numStdDev);
  return upper.map((upperBand, index) => {
    if (upperBand == null || lower[index] == null || middle[index] == null) return null;
    const bandwidth = ((upperBand - lower[index]) / middle[index]) * 100;
    return Number.isFinite(bandwidth) ? bandwidth : null;
  });
};
