import { trackRecord } from '../utils/analysisText';
import { FORECAST_MODELS } from '../utils/dashboardState';
import { formatDay, formatPrice } from '../utils/format';
import { SECOND_OPINION_MODEL } from '../utils/secondOpinion';
import { FOCUS } from '../utils/ui';

const SHOWN = 10;
const modelName = (id) => (id === SECOND_OPINION_MODEL ? 'TimesFM' : FORECAST_MODELS.find((model) => model.value === id)?.label ?? id);
const verdict = (value, yes, no) => (value == null ? '--' : value ? yes : no);

/** Earlier forecasts beside the price on the day they were for. */
export default function TrackRecordPanel({ record, currency, model }) {
  if (record.status === 'loading') return <p className="text-sm text-zinc-400">Loading…</p>;
  const rows = record.answer?.rows ?? [];
  if (!rows.length) return <p className="text-sm text-zinc-300">{trackRecord(record.answer, model).text}</p>;
  const models = [...new Set(rows.map((row) => row.model))];

  return (
    <div className="space-y-4">
      <ul className="space-y-2 text-sm leading-relaxed text-zinc-300">
        {models.map((id) => <li key={id}><span className="font-medium text-zinc-100">{modelName(id)}:</span> {trackRecord(record.answer, id).text}</li>)}
      </ul>
      <div role="region" aria-label="Earlier forecasts" tabIndex={0} className={`overflow-x-auto ${FOCUS}`}>
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="text-xs text-zinc-400">
            <tr className="border-b border-zinc-800">
              {['Made on', 'For', 'Model'].map((name) => <th key={name} scope="col" className="py-2 pr-4 font-medium">{name}</th>)}
              {['Forecast', '80% range', 'Price that day'].map((name) => <th key={name} scope="col" className="py-2 pr-4 text-right font-medium">{name}</th>)}
              {['In range', 'Direction'].map((name) => <th key={name} scope="col" className="py-2 pr-4 font-medium">{name}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800 text-zinc-200">
            {rows.slice(0, SHOWN).map((row, index) => (
              <tr key={index}>
                <td className="whitespace-nowrap py-2 pr-4">{formatDay(row.snapshotDate)}</td>
                <td className="whitespace-nowrap py-2 pr-4">{formatDay(row.targetDate)}</td>
                <td className="py-2 pr-4">{modelName(row.model)}</td>
                <td className="py-2 pr-4 text-right">{formatPrice(row.base, currency)}</td>
                <td className="whitespace-nowrap py-2 pr-4 text-right">{row.lower == null || row.upper == null ? '--' : `${formatPrice(row.lower)} to ${formatPrice(row.upper)}`}</td>
                <td className="py-2 pr-4 text-right">{formatPrice(row.actual, currency)}</td>
                <td className="py-2 pr-4">{verdict(row.inBand, 'Yes', 'No')}</td>
                <td className="py-2 pr-4">{verdict(row.directionHit, 'Right', 'Wrong')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > SHOWN ? <p className="text-xs text-zinc-400">The table shows {SHOWN} of {rows.length}.</p> : null}
    </div>
  );
}
