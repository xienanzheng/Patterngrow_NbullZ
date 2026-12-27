import { Card } from './Card';
import { trackRecord } from '../utils/analysisText';
import { forecastView } from '../utils/forecastText';
import { formatDay, formatPrice } from '../utils/format';
import { SECOND_OPINION_NAME, SECOND_OPINION_TEST } from '../utils/secondOpinion';

const HEADING = 'mt-3 border-t border-zinc-800 pt-3 text-sm font-medium text-zinc-200';

/** The forecast the daily job saved, from its own last price on. */
function SecondOpinion({ opinion, currency }) {
  const end = opinion.points.at(-1);
  return (
    <>
      <h3 className={HEADING}>{SECOND_OPINION_NAME}</h3>
      <p className="mt-1 text-sm text-zinc-200">
        {formatPrice(end.value, currency)} by {formatDay(end.date)}{end.lower != null && end.upper != null
          ? `, 80% range ${formatPrice(end.lower, currency)} to ${formatPrice(end.upper, currency)}` : ''}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">{SECOND_OPINION_TEST} It used prices up to {formatDay(opinion.asOf)}.</p>
    </>
  );
}

/**
 * `pricesTo` is the day of the last price used, `inputs` the days there are and the days a forecast needs, `record`
 * the answer of /accountability and `opinion` the second opinion while it is shown.
 */
export default function ForecastCard({ forecast, model, pricesTo, inputs, currency, record, opinion, loading, ...props }) {
  if (loading && !forecast) {
    return <Card title="Forecast" {...props}><p className="min-h-40 text-sm text-zinc-400">Loading…</p></Card>;
  }
  const view = forecastView(forecast, { inputs, currency, pricesTo });
  const past = trackRecord(record?.answer, model);
  return (
    <Card title="Forecast" {...props}>
      {view.missing ? <p className="text-sm text-zinc-300">{view.missing}</p> : (
        <>
          <p className="text-sm text-zinc-300">
            {view.when} <span className="block text-2xl font-semibold text-zinc-100">{view.range}</span>
          </p>
          <p className="mt-1 text-sm text-zinc-200">8 times in 10, based on how much this stock has been moving.</p>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">{view.basis}</p>
          <h3 className={HEADING}>How it did before</h3>
          <p className="mt-1 text-sm leading-relaxed text-zinc-300">
            In our test, 79% of prices ended inside the range after 60 trading days, 75 to 83% depending on the year.
          </p>
          <p className="mt-1 text-sm leading-relaxed text-zinc-300">
            {record?.status === 'loading' ? 'Loading…' : past.text}{past.graded > 0 && past.few ? ' That is too few to judge it.' : ''}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            This is a range, not a direction. In our test of 112 stocks, no method beat assuming the price stays put.
          </p>
        </>
      )}
      {opinion ? <SecondOpinion opinion={opinion} currency={currency} /> : null}
    </Card>
  );
}
