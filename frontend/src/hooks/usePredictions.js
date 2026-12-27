import { useState } from 'react';
import { createPrediction, getPredictions, withdrawPrediction } from '../services/api';
import { callName } from '../utils/home';
import { predictionText, withRow } from '../utils/predictions';
import { useAccountData } from './useAccountData';

/**
 * The reader's own calls, one copy for My page and the Stock tab. `rows` is null until they have arrived; `error` says
 * why they could not be loaded. `message` says how the last change went, as `{ symbol, text }`, and is null before it.
 * `withdrawing` has the IDs of the calls that are being withdrawn.
 */
export function usePredictions(accessToken) {
  const { data, error, reload, setData } = useAccountData(getPredictions, accessToken);
  const [message, setMessage] = useState(null);
  const [withdrawing, setWithdrawing] = useState([]);

  // True when it was saved. The calls are read again for the record, also after a failure: one can have been marked in
  // the meantime. Nothing waits for that, because it can take a while.
  const change = async (symbol, work, done) => {
    setMessage(null);
    let saved = false;
    let text;
    try {
      const { row } = await work();
      saved = true;
      text = done(row);
      setData((prev) => prev && { ...prev, rows: withRow(prev.rows, row) });
    } catch (err) {
      text = err.message;
    }
    setMessage({ symbol, text });
    reload();
    return saved;
  };

  const add = (call) => change(call.symbol, () => createPrediction(call, accessToken), (row) => `Saved ${row.symbol}: ${predictionText(row)}.`);

  const withdraw = async (id) => {
    const { symbol, horizonDays } = data.rows.find((row) => row.id === id);
    setWithdrawing((ids) => [...ids, id]);
    await change(symbol, () => withdrawPrediction(id, accessToken), () => `Withdrew your ${callName(horizonDays)} on ${symbol}.`);
    setWithdrawing((ids) => ids.filter((other) => other !== id));
  };

  return {
    rows: data?.rows ?? null, summary: data?.summary ?? null, older: data?.older ?? 0, notSetUp: Boolean(data?.notSetUp),
    error, reload, add, withdraw, withdrawing, message,
  };
}
