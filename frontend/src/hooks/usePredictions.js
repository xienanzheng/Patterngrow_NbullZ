import { useState } from 'react';
import { createPrediction, getPredictions, withdrawPrediction } from '../services/api';
import { callName } from '../utils/home';
import { predictionText } from '../utils/predictions';
import { useAccountData } from './useAccountData';

/**
 * The reader's own calls, one copy for My page and the Stock tab. `rows` is null until they have arrived; `error` says
 * why they could not be loaded. `message` says how the last change went, as `{ symbol, text }`, and is null before it.
 */
export function usePredictions(accessToken) {
  const { data, error, reload } = useAccountData(getPredictions, accessToken);
  const [message, setMessage] = useState(null);

  // True when it was saved. The calls are read again even after a failure: one can have been marked in the meantime.
  const change = async (symbol, work, done) => {
    setMessage(null);
    let saved = false;
    let text;
    try {
      const { row } = await work();
      saved = true;
      text = done(row);
    } catch (err) {
      text = err.message;
    }
    await reload();
    setMessage({ symbol, text });
    return saved;
  };

  const add = (call) => change(call.symbol, () => createPrediction(call, accessToken), (row) => `Saved ${row.symbol}: ${predictionText(row)}.`);

  const withdraw = (id) => {
    const { symbol, horizonDays } = data.rows.find((row) => row.id === id);
    return change(symbol, () => withdrawPrediction(id, accessToken), () => `Withdrew your ${callName(horizonDays)} on ${symbol}.`);
  };

  return {
    rows: data?.rows ?? null, summary: data?.summary ?? null, notSetUp: Boolean(data?.notSetUp), error, reload, add, withdraw, message,
  };
}
