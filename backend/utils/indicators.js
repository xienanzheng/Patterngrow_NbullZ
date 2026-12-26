// Technical indicator helpers translated from the Python implementation.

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
  const result = new Array(points.length).fill(null);
  let gainAvg = 0;
  let lossAvg = 0;

  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i] == null || closes[i - 1] == null) {
      // Data gap: carry the previous reading instead of coercing null to 0,
      // which would register a phantom crash and skew the averages.
      result[i] = result[i - 1];
      continue;
    }
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;

    if (i <= window) {
      gainAvg += gain;
      lossAvg += loss;
      if (i === window) {
        gainAvg /= window;
        lossAvg /= window;
        const rs = lossAvg === 0 ? 100 : gainAvg / lossAvg;
        result[i] = 100 - 100 / (1 + rs);
      }
      continue;
    }

    gainAvg = (gainAvg * (window - 1) + gain) / window;
    lossAvg = (lossAvg * (window - 1) + loss) / window;
    const rs = lossAvg === 0 ? 100 : gainAvg / lossAvg;
    result[i] = 100 - 100 / (1 + rs);
  }

  return result;
};

export const calculateMACD = (points, shortWindow = 12, longWindow = 26, signalWindow = 9) => {
  const closes = points.map(getClose);
  const expShort = ema(closes, shortWindow);
  const expLong = ema(closes, longWindow);
  const macd = expShort.map((value, index) => {
    if (value == null || expLong[index] == null) return null;
    return value - expLong[index];
  });
  const signal = ema(macd, signalWindow);
  return { macd, signal };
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
    if (rangeHigh === rangeLow) {
      percentK[i] = 0;
    } else {
      percentK[i] = ((close - rangeLow) / (rangeHigh - rangeLow)) * 100;
    }
  }

  const percentD = rolling(percentK, dWindow, (slice) => {
    const valid = slice.filter((value) => value != null);
    if (!valid.length) return null;
    return valid.reduce((acc, value) => acc + value, 0) / valid.length;
  });
  return { percentK, percentD };
};

export const calculateVWAP = (points, window = 14) => {
  // True VWAP resets each trading session, which cumulative-since-history VWAP
  // does not respect for multi-day daily data. Use a rolling window (default 14
  // bars) as the standard substitute for single-session VWAP on daily charts.
  const result = new Array(points.length).fill(null);

  points.forEach((_, index) => {
    const slice = points.slice(Math.max(0, index - (window - 1)), index + 1);
    let sumPV = 0;
    let sumV = 0;
    slice.forEach((row) => {
      const volume = getVolume(row);
      const high = getHigh(row);
      const low = getLow(row);
      const close = getClose(row);
      if (!volume || high == null || low == null || close == null) return;
      const typicalPrice = (high + low + close) / 3;
      sumPV += typicalPrice * volume;
      sumV += volume;
    });
    result[index] = sumV > 0 ? sumPV / sumV : null;
  });

  return result;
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

export const calculateIchimoku = (points) => {
  const highs = points.map(getHigh);
  const lows = points.map(getLow);
  const closes = points.map(getClose);

  const conversionLine = rolling(closes, 9, (_slice, index) => {
    const high = Math.max(...highs.slice(index - 8, index + 1));
    const low = Math.min(...lows.slice(index - 8, index + 1));
    return (high + low) / 2;
  });

  const baseLine = rolling(closes, 26, (_slice, index) => {
    const high = Math.max(...highs.slice(index - 25, index + 1));
    const low = Math.min(...lows.slice(index - 25, index + 1));
    return (high + low) / 2;
  });

  const leadingSpanA = conversionLine.map((value, index) => {
    if (value == null || baseLine[index] == null) return null;
    return { index: index + 26, value: (value + baseLine[index]) / 2 };
  });

  const leadingSpanB = rolling(closes, 52, (_slice, index) => {
    const high = Math.max(...highs.slice(index - 51, index + 1));
    const low = Math.min(...lows.slice(index - 51, index + 1));
    return (high + low) / 2;
  }).map((value, index) => ({ index: index + 26, value }));

  const laggingSpan = closes.map((close, index) => ({ index: index - 26, value: close }));

  return {
    conversionLine,
    baseLine,
    leadingSpanA,
    leadingSpanB,
    laggingSpan,
  };
};
