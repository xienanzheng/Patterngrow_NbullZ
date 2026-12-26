import { useEffect, useId, useState } from 'react';
import { Brush, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Figure } from './Card';
import { getEvaluation, runBacktest } from '../services/api';
import { BACKTEST_PERIODS, backtestView, evaluationProblem, evaluationView, readBacktest } from '../utils/backtestText';
import { labelDecimals } from '../utils/chartData';
import { loadProblem, STRATEGIES } from '../utils/dashboardState';
import { formatChange, formatDay, formatNumber, formatPrice, formatShare, NO_VALUE } from '../utils/format';
import { BUTTON, directionColor, FIELD, PRIMARY } from '../utils/ui';

const BENCHMARKS = [
  { label: 'S&P 500 (SPY)', value: 'SPY' },
  { label: 'Nasdaq-100 (QQQ)', value: 'QQQ' },
  { label: 'Dow Jones (DIA)', value: 'DIA' },
];
const SHOWN_TRADES = 25;
const TICK = { fontSize: 12, fill: '#a1a1aa' };
const HEAD = 'py-2 pl-4 text-right font-medium';
const CELL = 'py-2 pl-4 text-right';

function Field({ label, options, onChange, ...props }) {
  const id = useId();
  const change = (event) => onChange(event.target.value);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-zinc-400">{label}</label>
      {options ? (
        <select id={id} onChange={change} className={FIELD} {...props}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : <input id={id} onChange={change} className={FIELD} {...props} />}
    </div>
  );
}

function Backtest({ view }) {
  return <Card title={view.title}>{view.missing ? <p className="text-sm text-zinc-300">{view.missing}</p> : <BacktestResult view={view} />}</Card>;
}

function BacktestResult({ view }) {
  const values = view.rows.flatMap((row) => [row.strategy, row.benchmark]).filter((value) => value != null);
  const decimals = labelDecimals(Math.min(...values), Math.max(...values));
  const [allTrades, setAllTrades] = useState(false);
  const trades = allTrades ? view.trades : view.trades.slice(0, SHOWN_TRADES);
  const held = `${view.benchmark}, bought and held`;
  // Amounts have no currency: the account is imaginary and holds whatever the stock trades in.
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Figure label="End value" value={formatPrice(view.finalValue)} />
        <Figure label="Return" value={formatChange(view.totalReturn)} className={directionColor(view.totalReturn)} />
        <Figure label={held} value={formatChange(view.benchmarkReturn)} className={directionColor(view.benchmarkReturn)} />
        <Figure label="Largest fall from a peak" value={formatChange(view.maxDrawdown)} />
      </dl>
      <div className="mt-4 h-72" role="img" aria-label={`Account value over time: the strategy ended at ${formatChange(view.totalReturn)}, ${held}, at ${formatChange(view.benchmarkReturn)}.`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={view.rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#27272a" vertical={false} />
            <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={48} tick={TICK} stroke="#3f3f46" />
            <YAxis domain={['auto', 'auto']} width="auto" tickFormatter={(value) => formatNumber(value, decimals)} tick={TICK} stroke="#3f3f46" />
            <Tooltip
              formatter={(value, name) => [formatPrice(value), name]}
              labelFormatter={formatDay}
              contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: 6, fontSize: 12 }}
            />
            <Legend verticalAlign="top" align="left" height={28} itemSorter={null} wrapperStyle={{ fontSize: 12 }} />
            <Brush dataKey="date" tickFormatter={formatDay} travellerWidth={12} height={24} stroke="#71717a" fill="#18181b" />
            <Line type="linear" dataKey="strategy" name="Strategy" stroke="#fbbf24" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="linear" dataKey="benchmark" name={held} stroke="#d4d4d8" strokeWidth={1.5} strokeDasharray="5 3" dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">{view.rules} Returns are after simulated trading costs, from price changes only, and exclude dividends.</p>

      <h3 className="mt-5 text-sm font-semibold text-zinc-100">Trades</h3>
      {view.trades.length ? (
        <div className="mt-1 max-h-96 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-zinc-900 text-xs text-zinc-400">
              <tr>
                <th scope="col" className="py-2 text-left font-medium">Date</th>
                <th scope="col" className="py-2 pl-4 text-left font-medium">Trade</th>
                <th scope="col" className={HEAD}>Price</th>
                <th scope="col" className={HEAD}>Gain on it</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800 text-zinc-100">
              {trades.map((trade, index) => (
                <tr key={`${trade.date}-${index}`}>
                  <td className="py-2 text-zinc-300">{formatDay(trade.date)}</td>
                  <td className="py-2 pl-4">{trade.what}</td>
                  <td className={CELL}>{formatPrice(trade.price)}</td>
                  <td className={`${CELL} ${directionColor(trade.change)}`}>{trade.change == null ? '' : formatChange(trade.change)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.trades.length > trades.length ? <button type="button" onClick={() => setAllTrades(true)} className={`mt-2 ${BUTTON}`}>Show all {view.trades.length}</button> : null}
        </div>
      ) : <p className="mt-1 text-sm text-zinc-300">This strategy made no trade in this period.</p>}
    </>
  );
}

function Evaluation({ view }) {
  const { strategy, direction } = view;
  return (
    <Card title={`Model check: ${view.title}`}>
      <table className="w-full text-sm">
        <thead className="border-b border-zinc-800 text-xs text-zinc-400">
          <tr>
            <th scope="col" className="py-2 text-left font-medium">Forecast</th>
            <th scope="col" className={HEAD}>Average miss</th>
            <th scope="col" className={HEAD}>Miss in %</th>
            <th scope="col" className={`${HEAD} hidden sm:table-cell`}>Miss, large ones weigh more (RMSE)</th>
            <th scope="col" className={HEAD}>Direction right</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800 text-zinc-100">
          {view.rows.map((row) => (
            <tr key={row.name}>
              <th scope="row" className="py-2 text-left font-medium">{row.name}</th>
              <td className={CELL}>{formatPrice(row.miss)}</td>
              <td className={CELL}>{row.missPercent == null ? NO_VALUE : `${formatNumber(row.missPercent, 1, { fixed: true })}%`}</td>
              <td className={`${CELL} hidden sm:table-cell`}>{formatPrice(row.rmse)}</td>
              <td className={CELL}>{formatShare(row.direction)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{view.note}</p>

      <h3 className="mt-5 text-sm font-semibold text-zinc-100">Next {direction?.horizon ?? 5} trading days</h3>
      {direction ? (
        <>
          <p className="mt-1 text-sm text-zinc-200">{formatShare(direction.probUp)} chance of a rise, by a separate direction model.</p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">{direction.record}{direction.better === false ? ' It has not beaten that simple guess.' : ''}</p>
        </>
      ) : <p className="mt-1 text-sm text-zinc-300">Not enough history for the direction model.</p>}

      <h3 className="mt-5 text-sm font-semibold text-zinc-100">{strategy.title}</h3>
      <p className="mt-1 text-xs text-zinc-400">The strategy on the last 30% of the period, without a stop loss or take profit.</p>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Figure label="Return" value={formatChange(strategy.result)} className={directionColor(strategy.result)} />
        <Figure label="Same stock, bought and held" value={formatChange(strategy.hold)} className={directionColor(strategy.hold)} />
        <Figure label="Trades that made money" value={strategy.winners} />
        <Figure label="Largest fall from a peak" value={formatChange(strategy.maxDrawdown)} />
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">{strategy.sizing} Returns exclude dividends.</p>
    </Card>
  );
}

const IDLE = { status: 'idle' }; // then 'loading', 'done' with `view`, or 'failed' with `message`

export default function AdvancedBacktest({ symbol, accessToken = null }) {
  const [form, setForm] = useState({ symbol, benchmark: 'SPY', period: '1y', strategy: 'sma', capital: '10000', stopLoss: '5', takeProfit: '10' });
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  useEffect(() => { setForm((prev) => ({ ...prev, symbol })); }, [symbol]);

  const [problem, setProblem] = useState('');
  const [backtest, setBacktest] = useState(IDLE);
  const [evaluation, setEvaluation] = useState(IDLE);

  // Both keep the request they were made with, so a result never changes with the form.
  const start = async (current, setState, ask, explain = loadProblem) => {
    if (current.status === 'loading') return;
    const { run, problem: wrong } = readBacktest(form);
    setProblem(wrong ?? '');
    if (!run) return;
    setState({ status: 'loading' });
    try {
      setState({ status: 'done', view: await ask(run) });
    } catch (err) {
      setState({ status: 'failed', message: explain(err) });
    }
  };
  const runTest = (event) => {
    event.preventDefault();
    start(backtest, setBacktest, async (run) => backtestView(await runBacktest(run, accessToken), run));
  };
  const checkModels = () => start(evaluation, setEvaluation, async (run) => (
    evaluationView(await getEvaluation(run.symbol, { range: run.period, indicator: run.strategy }))), evaluationProblem);

  return (
    <div className="space-y-4">
      <Card title="Backtest a strategy">
        <form onSubmit={runTest}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label="Ticker" value={form.symbol} onChange={(value) => set('symbol')(value.toUpperCase())} autoComplete="off" spellCheck="false" />
            <Field label="Compare with" value={form.benchmark} onChange={set('benchmark')} options={BENCHMARKS} />
            <Field label="Period" value={form.period} onChange={set('period')} options={BACKTEST_PERIODS} />
            <Field label="Strategy" value={form.strategy} onChange={set('strategy')} options={STRATEGIES} />
            <Field label="Starting amount" value={form.capital} onChange={set('capital')} type="number" inputMode="decimal" min="1" step="any" />
            <Field label="Stop loss, % (0 for none)" value={form.stopLoss} onChange={set('stopLoss')} type="number" inputMode="decimal" min="0" max="99" step="any" />
            <Field label="Take profit, % (0 for none)" value={form.takeProfit} onChange={set('takeProfit')} type="number" inputMode="decimal" min="0" max="99" step="any" />
          </div>
          <p className="mt-2 text-xs text-zinc-400">{STRATEGIES.find((item) => item.value === form.strategy).rule}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" aria-disabled={backtest.status === 'loading'} className={PRIMARY}>{backtest.status === 'loading' ? 'Running…' : 'Run backtest'}</button>
            <button type="button" aria-disabled={evaluation.status === 'loading'} onClick={checkModels} className={BUTTON}>{evaluation.status === 'loading' ? 'Checking…' : 'Check the forecast models'}</button>
          </div>
        </form>
        <div role="alert" className="text-sm text-red-300">
          {[...new Set([problem, backtest.message, evaluation.message])].filter(Boolean).map((text) => <p key={text} className="mt-3">{text}</p>)}
        </div>
      </Card>
      {backtest.status === 'done' ? <Backtest key={backtest.view.title} view={backtest.view} /> : null}
      {evaluation.status === 'done' ? <Evaluation view={evaluation.view} /> : null}
    </div>
  );
}
