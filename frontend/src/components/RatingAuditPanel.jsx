import { useEffect, useRef, useState } from 'react';
import { FoldedCard } from './Card';
import { createLatestRequestGate, getRecordedHistory } from '../services/api';
import { recordingText, SCORE_PARTS, scoreView } from '../utils/analysisText';
import { FORECAST_MODELS } from '../utils/dashboardState';
import { formatDay, formatNumber, formatPrice, formatSigned, NO_VALUE } from '../utils/format';
import { BUTTON, directionColor, FOCUS } from '../utils/ui';

const RULES = {
  sma: 'Up when the price is above its 20-day average, down when it is below.',
  rsi: 'Up under 30, down over 70. RSI is over 14 days and smoothed over 3.',
  macd: 'Up when MACD is above its signal line, down when it is below.',
  bollinger: 'Up when the price is below the lower band, down when it is above the upper band.',
  stochastic: 'Up under 20, down over 80.',
  adx: 'Counts only from ADX 25. Up when upward movement is stronger, down when downward movement is.',
};

const SCALE = [
  ['Strong Buy', '+0.60 or more'], ['Medium Buy', '+0.35 to +0.60'], ['Buy', '+0.15 to +0.35'], ['Neutral', '−0.15 to +0.15'],
  ['Sell', '−0.35 to −0.15'], ['Medium Sell', '−0.60 to −0.35'], ['Strong Sell', '−0.60 or less'],
];

const HEAD = 'border-b border-zinc-800 text-left text-xs text-zinc-400';
const modelName = (id) => FORECAST_MODELS.find((model) => model.value === id)?.label ?? id ?? NO_VALUE;

function measured(key, m = {}) {
  return {
    sma: `Price ${formatPrice(m.close)}, average ${formatPrice(m.sma20)}`,
    rsi: `RSI ${formatNumber(m.rsiSmoothed3, 1)}`,
    macd: `MACD ${formatPrice(m.macd)}, signal ${formatPrice(m.macdSignal)}`,
    bollinger: `Price ${formatPrice(m.close)}, bands ${formatPrice(m.bollingerLower)} to ${formatPrice(m.bollingerUpper)}`,
    stochastic: `%K ${formatNumber(m.stochasticK14, 1)}`,
    adx: `ADX ${formatNumber(m.adx14, 1)}, upward ${formatNumber(m.plusDI, 1)}, downward ${formatNumber(m.minusDI, 1)}`,
  }[key];
}

function SavedTable({ title, section, columns }) {
  const rows = (section?.rows ?? []).slice(0, 10);
  return (
    <div>
      <h4 className="text-xs font-medium text-zinc-200">{title}</h4>
      {section?.status !== 'available' ? <p className="mt-1 text-sm text-zinc-300">These records could not be read.</p>
        : !rows.length ? <p className="mt-1 text-sm text-zinc-300">Nothing has been saved for this stock yet.</p> : (
          <div role="region" aria-label={title} tabIndex={0} className={`mt-1 overflow-x-auto ${FOCUS}`}>
            <table className="w-full min-w-[24rem] text-sm">
              <thead className={HEAD}><tr>{columns.map(([name]) => <th key={name} scope="col" className="py-2 pr-4 font-medium">{name}</th>)}</tr></thead>
              <tbody className="divide-y divide-zinc-800 text-zinc-200">
                {rows.map((row, index) => <tr key={index}>{columns.map(([name, value]) => <td key={name} className="py-1.5 pr-4">{value(row)}</td>)}</tr>)}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

const score = (row) => `${formatSigned(row.score)}${row.label ? ` ${row.label}` : ''}`;

function SavedScores({ symbol, token }) {
  const [saved, setSaved] = useState(null); // { symbol, answer } or { symbol, error }
  const [loading, setLoading] = useState(false);
  const requests = useRef(null);
  if (requests.current == null) requests.current = createLatestRequestGate();
  useEffect(() => {
    const current = requests.current;
    return () => current.cancel();
  }, []);

  const load = async () => {
    const request = requests.current.start();
    setLoading(true);
    let result;
    try {
      const answer = await getRecordedHistory(symbol, { token, signal: request.signal });
      result = answer?.symbol === symbol ? { answer } : { error: true };
    } catch {
      result = { error: true };
    }
    if (!request.isCurrent()) return;
    setSaved(result);
    setLoading(false);
  };

  return (
    <div>
      <h3 className="text-sm font-medium text-zinc-100">Earlier scores</h3>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
        A score is saved once a day for stocks in the daily summary, and with a saved forecast unless you changed the weights. Days without a record are left out. Older rules may have been in use then.
      </p>
      {token ? (
        <button type="button" aria-disabled={loading} onClick={() => { if (!loading) load(); }} className={`mt-2 ${BUTTON}`}>{loading ? 'Loading…' : saved ? 'Load again' : 'Show earlier scores'}</button>
      ) : <p className="mt-2 text-sm text-zinc-300">Sign in to see them.</p>}
      {saved?.error ? <p role="alert" className="mt-2 text-sm text-amber-200">Earlier scores could not be loaded. Try again.</p> : null}
      {saved?.answer ? (
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <SavedTable
            title="From the daily summary"
            section={saved.answer.decisionLog}
            columns={[['Day', (row) => formatDay(row.decisionDate)], ['Score', score]]}
          />
          <SavedTable
            title="With a forecast"
            section={saved.answer.forecastLog}
            columns={[['Day', (row) => formatDay(row.snapshotDate)], ['Model', (row) => modelName(row.model)], ['Score', score]]}
          />
        </div>
      ) : null}
    </div>
  );
}

/** How the signal score came about: every indicator with its rule, reading, weight and effect. */
export default function RatingAuditPanel({ snapshot, token }) {
  if (!snapshot) return null;
  const { symbol, conviction } = snapshot;
  const { missing } = scoreView(conviction);
  const { votes = {}, normalizedWeights: weights = {}, contributions = {}, measurements } = conviction ?? {};
  const saved = recordingText(snapshot);
  const effect = (vote) => (vote > 0 ? 'Up' : vote < 0 ? 'Down' : 'None');

  return (
    <FoldedCard title="How the signal score is worked out">
      <div className="space-y-5">
        {missing ? <p className="text-sm text-zinc-300">{missing}</p> : (
          <>
            <p className="max-w-prose text-sm leading-relaxed text-zinc-300">
              Each of six indicators says up (+1), down (−1) or nothing (0). Each answer is multiplied by its weight, and the results are added up.
            </p>
            <div role="region" aria-label="The six parts of the score" tabIndex={0} className={`overflow-x-auto ${FOCUS}`}>
              <table className="w-full min-w-[36rem] text-sm">
                <thead className={HEAD}>
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">Indicator and rule</th>
                    <th scope="col" className="py-2 pr-4 font-medium">Now</th>
                    <th scope="col" className="py-2 pr-4 font-medium">Says</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Weight</th>
                    <th scope="col" className="py-2 text-right font-medium">Effect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800 text-zinc-200">
                  {Object.entries(SCORE_PARTS).map(([key, name]) => (
                    <tr key={key} className="align-top">
                      <th scope="row" className="max-w-64 py-2 pr-4 text-left font-medium">{name}<span className="block text-xs font-normal leading-relaxed text-zinc-400">{RULES[key]}</span></th>
                      <td className="py-2 pr-4">{measured(key, measurements)}</td>
                      <td className="py-2 pr-4">{effect(votes[key])}</td>
                      <td className="py-2 pr-4 text-right">{weights[key] == null ? NO_VALUE : `${formatNumber(weights[key] * 100, 1)}%`}</td>
                      <td className={`py-2 text-right font-medium ${directionColor(contributions[key])}`}>{formatSigned(contributions[key])}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr className="border-t border-zinc-700"><th scope="row" colSpan={4} className="py-2 pr-4 text-left font-medium text-zinc-100">Signal score</th><td className="py-2 text-right font-semibold text-zinc-100">{formatSigned(conviction.score)}</td></tr></tfoot>
              </table>
            </div>
          </>
        )}
        <div>
          <h3 className="text-sm font-medium text-zinc-100">Names for the score</h3>
          <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
            {SCALE.map(([name, range]) => <div key={name}><dt className="inline text-zinc-200">{name}</dt> <dd className="text-xs text-zinc-400">{range}</dd></div>)}
          </dl>
        </div>
        {saved ? <p className="text-sm text-zinc-300">{saved}</p> : null}
        <SavedScores key={symbol} symbol={symbol} token={token} />
      </div>
    </FoldedCard>
  );
}
