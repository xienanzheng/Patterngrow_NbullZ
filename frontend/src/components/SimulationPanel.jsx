import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Figure } from './Card';
import { simulationView } from '../utils/analysisText';
import { barTime, formatBarTime, labelDecimals } from '../utils/chartData';
import { formatChange, formatNumber, formatPrice } from '../utils/format';
import { directionColor } from '../utils/ui';

/** Simulated trading of one strategy over the bars on the chart. */
export default function SimulationPanel({ payload }) {
  const view = simulationView(payload);
  if (!view) return <p className="text-sm text-zinc-300">There is no simulated trading for this chart.</p>;

  const { interval, history, simulation, simulationSummary } = payload;
  const { exchangeTimezone: timeZone, datePrecision } = history.at(-1) ?? {};
  const label = (date) => formatBarTime(barTime({ date, exchangeTimezone: timeZone, datePrecision }, interval), { interval, timeZone });
  const values = simulation.map((point) => point.value);
  const decimals = labelDecimals(Math.min(...values), Math.max(...values));
  // Amounts have no currency: the account is imaginary and holds whatever the stock trades in.
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium text-zinc-100">{view.title}</p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">{view.strategy.rule}</p>
      </div>
      {view.missing ? <p className="text-sm text-zinc-300">{view.missing}</p> : (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Figure label="Start" value={formatPrice(view.capital)} />
            <Figure label="End" value={formatPrice(view.finalValue)} />
            <Figure label="Return" value={formatChange(view.totalReturn)} className={directionColor(view.totalReturn)} />
            <Figure label="Trades" value={formatNumber(view.trades, 0)} note={view.costsPaid == null ? null : `Costs ${formatPrice(view.costsPaid)}`} />
          </dl>
          <div className="h-56" role="img" aria-label={`Account value from ${formatPrice(view.capital)} to ${formatPrice(view.finalValue)}.`}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={simulation} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#27272a" vertical={false} />
                <XAxis dataKey="date" tickFormatter={label} minTickGap={48} tick={{ fontSize: 12, fill: '#a1a1aa' }} stroke="#3f3f46" />
                <YAxis domain={['auto', 'auto']} width="auto" tickFormatter={(value) => formatNumber(value, decimals)} tick={{ fontSize: 12, fill: '#a1a1aa' }} stroke="#3f3f46" />
                <Tooltip
                  formatter={(value) => [formatPrice(value), 'Account']}
                  labelFormatter={label}
                  contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: 6, fontSize: 12 }}
                />
                <Line type="linear" dataKey="value" stroke="#22d3ee" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
      <p className="text-xs leading-relaxed text-zinc-400">
        {simulationSummary?.sizing ? `${simulationSummary.sizing} ` : ''}Returns are from price changes only and exclude dividends. This is a simulation on past prices.
      </p>
    </div>
  );
}
