import { useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Figure, RetryButton } from './Card';
import RemoveButton from './RemoveButton';
import { useAccountData } from '../hooks/useAccountData';
import { useOneRequest } from '../hooks/useOneRequest';
import { getPractice, startPractice, stopPractice } from '../services/api';
import { formatChange, formatDay, formatPrice } from '../utils/format';
import { practiceView } from '../utils/practice';
import { BUTTON, directionColor, PRIMARY, WIDE } from '../utils/ui';

const SHOWN_TRADES = 20;
const TICK = { fontSize: 12, fill: '#a1a1aa' };
const HEADING = 'mt-5 text-sm font-semibold text-zinc-100';
const HEAD = 'py-2 pl-3 text-right font-medium';
const CELL = 'py-2 pl-3 text-right align-top';
const HELD = 'Just holding them all';
const money = (value) => formatPrice(value, 'USD');

function ValueChart({ rows, strategy, hold }) {
  return (
    <div className="mt-4 h-64" role="img" aria-label={`Value over time: the strategy is at ${formatChange(strategy.change)}, and just holding is at ${formatChange(hold.change)}.`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart data={rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="#27272a" vertical={false} />
          <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={48} tick={TICK} stroke="#3f3f46" />
          <YAxis domain={['auto', 'auto']} width="auto" tickFormatter={money} tick={TICK} stroke="#3f3f46" />
          <Tooltip
            formatter={(value, name) => [money(value), name]}
            labelFormatter={formatDay}
            contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: 6, fontSize: 12 }}
          />
          <Legend verticalAlign="top" align="left" height={28} itemSorter={null} wrapperStyle={{ fontSize: 12 }} />
          <Line type="linear" dataKey="strategy" name="Strategy" stroke="#fbbf24" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line type="linear" dataKey="hold" name={HELD} stroke="#d4d4d8" strokeWidth={1.5} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Trades({ trades }) {
  const [all, setAll] = useState(false);
  if (!trades.length) return <p className="mt-1 text-sm text-zinc-300">None yet.</p>;
  return (
    <>
      <ul className="mt-1 divide-y divide-zinc-800 text-sm">
        {(all ? trades : trades.slice(0, SHOWN_TRADES)).map((trade) => (
          <li key={`${trade.day} ${trade.what}`} className="py-2">
            <div className="flex flex-wrap justify-between gap-x-3 text-zinc-100">
              <span className="font-medium">{trade.what}</span>
              <span>{money(trade.amount)} at {formatPrice(trade.price)}</span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-400">{formatDay(trade.day)}. The month before ended at {trade.reason}.</p>
          </li>
        ))}
      </ul>
      {!all && trades.length > SHOWN_TRADES ? <button type="button" onClick={() => setAll(true)} className={`mt-2 ${BUTTON}`}>Show all {trades.length}</button> : null}
    </>
  );
}

function Running({ account, stopping, onStop }) {
  const view = practiceView(account);
  return (
    <>
      <p className="text-sm text-zinc-300">{view.status}</p>
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
        <Figure label="Strategy" value={money(view.strategy.value)} note={formatChange(view.strategy.change)} className={directionColor(view.strategy.change)} />
        <Figure label={HELD} value={money(view.hold.value)} note={formatChange(view.hold.change)} className={directionColor(view.hold.change)} />
      </dl>
      {view.chart.length > 1 ? <ValueChart rows={view.chart} strategy={view.strategy} hold={view.hold} /> : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 lg:grid-cols-2">
        <div>
          <h3 className={HEADING}>Stocks</h3>
          <div className={`mt-1 max-h-96 overflow-y-auto ${WIDE}`}>
            <table className="w-full text-sm text-zinc-100">
              <thead className="sticky top-0 bg-zinc-900 text-xs text-zinc-400">
                <tr>
                  <th scope="col" className="py-2 text-left font-medium">Stock, and where the month before ended</th>
                  <th scope="col" className={HEAD}>Now</th>
                  <th scope="col" className={HEAD}>Strategy</th>
                  <th scope="col" className={HEAD}>Just held</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {view.stocks.map(({ symbol, state, reason, value, hold }) => (
                  <tr key={symbol}>
                    <th scope="row" className="py-2 text-left align-top font-normal">
                      <span className="font-semibold">{symbol}</span>
                      <span className="block text-xs text-zinc-400">{reason}</span>
                    </th>
                    <td className={`${CELL} whitespace-nowrap ${state === 'Cash' ? 'text-zinc-400' : ''}`}>{state}</td>
                    <td className={CELL}>{money(value)}</td>
                    <td className={`${CELL} text-zinc-300`}>{money(hold)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.skipped ? <p className="mt-2 text-xs leading-relaxed text-zinc-400">{view.skipped}</p> : null}
        </div>
        <div>
          <h3 className={HEADING}>Trades it made</h3>
          <Trades trades={view.trades} />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-zinc-800 pt-3">
        <p className="text-xs leading-relaxed text-zinc-400">To use a changed watchlist, stop this one and start again. Stopping deletes its record.</p>
        <RemoveButton name="the practice account and its record" action={stopping ? 'Stopping…' : 'Stop and delete'} busy={stopping} onRemove={onStop} />
      </div>
    </>
  );
}

/** The strategy that trades by itself with pretend money. Only the owner of the site has one. */
export default function PracticePanel({ accessToken, shown }) {
  const { data, error, reload, setData } = useAccountData(getPractice, accessToken, shown);
  const [busy, run] = useOneRequest();
  const [problem, setProblem] = useState(null);
  if (!accessToken || (data && !data.available)) return null;

  const change = (work) => run(async () => {
    setProblem(null);
    try {
      setData({ available: true, account: await work() });
    } catch (err) {
      setProblem(err.message);
    }
  });
  const start = () => change(async () => (await startPractice(accessToken)).account);
  const stop = () => change(async () => { await stopPractice(accessToken); return null; });

  return (
    <Card title="Automatic strategy" aside={<span className="text-xs font-medium text-emerald-300">Pretend money</span>}>
      <p className="mb-3 max-w-3xl text-sm leading-relaxed text-zinc-300">
        It buys and sells by itself with a pretend $500, split equally over the stocks on your watchlist. Once a month, after the first
        trading day, it holds every stock that ended the month before above its 10-month average, and keeps the money of the others in
        cash. It never sends an order to your broker.
      </p>
      {error ? (
        <div className="mb-3">
          <p role="alert" className="text-sm text-amber-200">{data ? 'The practice account could not be refreshed.' : 'The practice account could not be loaded.'} {error}</p>
          <RetryButton onRetry={reload} />
        </div>
      ) : null}
      {!data && !error ? <p className="text-sm text-zinc-400">Loading…</p> : null}
      {data?.account ? <Running account={data.account} stopping={busy} onStop={stop} /> : null}
      {data && !data.account ? (
        <button type="button" aria-disabled={busy} onClick={start} className={PRIMARY}>{busy ? 'Starting…' : 'Start with a pretend $500'}</button>
      ) : null}
      {problem ? <p role="alert" className="mt-3 text-sm text-amber-200">{problem}</p> : null}
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">
        Each trade costs 0.1% here, for the gap between the buying and the selling price. Dividends, taxes and interest on the cash are not counted.
      </p>
    </Card>
  );
}
