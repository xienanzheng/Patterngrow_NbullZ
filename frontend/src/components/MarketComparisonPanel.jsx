import { useEffect, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Figure, RetryButton } from './Card';
import SymbolSearch from './SymbolSearch';
import { getMarketComparison } from '../services/api';
import { labelDecimals } from '../utils/chartData';
import { loadProblem } from '../utils/dashboardState';
import { formatChange, formatDay, formatNumber, formatSigned, NO_VALUE } from '../utils/format';
import { comparisonView } from '../utils/researchText';
import { downloadResearchFile } from '../utils/researchWorkspace';
import { BUTTON, directionColor } from '../utils/ui';

const TICK = { fontSize: 12, fill: '#a1a1aa' };
const TOOLTIP = { backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: 6, fontSize: 12 };
const known = (value, format) => (Number.isFinite(value) ? format(value) : NO_VALUE);

/** Two symbols over the days both traded. `period` are the buttons that choose the period. */
export default function MarketComparisonPanel({ symbol, benchmark, range, period, onBenchmarkChange }) {
  const [result, setResult] = useState(null); // { request, answer } or { request, error }
  const [tries, setTries] = useState(0);
  const request = JSON.stringify([symbol, benchmark, range, tries]);

  useEffect(() => {
    const controller = new AbortController();
    const file = (outcome) => { if (!controller.signal.aborted) setResult({ request, ...outcome }); };
    getMarketComparison(symbol, { benchmark, range, signal: controller.signal })
      .then((answer) => file({ answer }))
      .catch((error) => file({ error: loadProblem(error) }));
    return () => controller.abort();
  }, [request, symbol, benchmark, range]);

  const { answer, error } = result?.request === request ? result : {};
  const view = answer ? comparisonView(answer) : null;
  const download = () => downloadResearchFile(
    JSON.stringify({ schemaVersion: 'patterngrow.comparison-snapshot.v1', exportedAt: new Date().toISOString(), dataset: answer }, null, 2),
    `${symbol}-vs-${benchmark}-${range}-comparison.json`, 'application/json',
  );

  return (
    <Card title={view?.title ?? `${symbol} and ${benchmark}`} aria-busy={!answer && !error}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {period}
        <div className="w-full sm:w-72">
          <SymbolSearch label="Compare with another ticker or company" placeholder="Compare with another" onSelect={onBenchmarkChange} />
        </div>
      </div>
      {error ? (
        <>
          <p role="alert" className="text-sm text-zinc-300">The comparison could not be loaded. {error}</p>
          <RetryButton onRetry={() => setTries((count) => count + 1)} />
        </>
      ) : !view ? <p role="status" className="min-h-80 text-sm text-zinc-400">Loading…</p>
        : view.missing ? <p className="text-sm text-zinc-300">{view.missing}</p>
          : <Comparison answer={answer} view={view} onDownload={download} />}
    </Card>
  );
}

function Comparison({ answer, view, onDownload }) {
  const { symbol, benchmark, comparison: { metrics } } = answer;
  const { rows, notes } = view;
  const values = rows.flatMap((row) => [row.symbolIndex, row.benchmarkIndex]).filter(Number.isFinite);
  const decimals = labelDecimals(Math.min(...values), Math.max(...values));
  return (
    <>
      <div className="h-80" role="img" aria-label={`${symbol} changed ${formatChange(metrics.symbolReturnPct)} and ${benchmark} ${formatChange(metrics.benchmarkReturnPct)}.`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId="comparison" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#27272a" vertical={false} />
            <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={48} tick={TICK} stroke="#3f3f46" />
            <YAxis domain={['auto', 'auto']} width={48} tickFormatter={(value) => formatNumber(value, decimals)} tick={TICK} stroke="#3f3f46" />
            <ReferenceLine y={100} stroke="#71717a" strokeDasharray="3 5" />
            <Tooltip contentStyle={TOOLTIP} labelFormatter={formatDay} formatter={(value, name) => [formatNumber(value, 2, { fixed: true }), name]} />
            <Legend verticalAlign="top" align="left" height={28} itemSorter={null} wrapperStyle={{ fontSize: 12 }} />
            <Line type="linear" dataKey="symbolIndex" name={symbol} stroke="#fbbf24" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="linear" dataKey="benchmarkIndex" name={benchmark} stroke="#d4d4d8" strokeWidth={1.5} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">Both start at 100 on the first day they share. Price only, without dividends. {notes.join(' ')}</p>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Figure label={symbol} value={formatChange(metrics.symbolReturnPct)} className={directionColor(metrics.symbolReturnPct)} />
        <Figure label={benchmark} value={formatChange(metrics.benchmarkReturnPct)} className={directionColor(metrics.benchmarkReturnPct)} />
        <Figure label="Difference" value={known(metrics.relativePerformancePp, (value) => `${formatSigned(value)} points`)} className={directionColor(metrics.relativePerformancePp)} />
        <Figure label="Correlation" value={formatNumber(metrics.correlation, 2, { fixed: true })} note="1 is together, 0 unrelated, −1 opposite" />
        <Figure label="Beta" value={formatNumber(metrics.beta, 2, { fixed: true })} note={`Usual move for each 1% in ${benchmark}`} />
        <Figure label="Tracking error" value={known(metrics.trackingErrorPct, (value) => `${formatNumber(value, 1, { fixed: true })}%`)} note="How much their daily changes differ, per year" />
      </dl>

      {rows.some((row) => Number.isFinite(row.rollingCorrelation20)) ? (
        <>
          <h3 className="mt-5 text-sm font-semibold text-zinc-100">20-day correlation</h3>
          <div className="mt-2 h-32" role="img" aria-label="Correlation of the last 20 daily changes, day by day">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={rows} syncId="comparison" margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                <XAxis dataKey="date" hide />
                <YAxis domain={[-1, 1]} ticks={[-1, 0, 1]} interval={0} width={48} tickFormatter={(value) => formatNumber(value, 0)} tick={TICK} stroke="#3f3f46" />
                <ReferenceLine y={0} stroke="#3f3f46" />
                <Tooltip contentStyle={TOOLTIP} labelFormatter={formatDay} formatter={(value) => [formatNumber(value, 2, { fixed: true }), 'Correlation']} />
                <Line type="linear" dataKey="rollingCorrelation20" stroke="#22d3ee" strokeWidth={1.5} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      ) : null}
      <button type="button" onClick={onDownload} className={`mt-4 ${BUTTON}`}>Download as JSON</button>
    </>
  );
}
