import { Card } from './Card';
import { directionView, notEnoughHistory, trackRecord } from '../utils/analysisText';
import { FORECAST_MODELS } from '../utils/dashboardState';
import { formatChange, formatDay, formatPrice, formatShare } from '../utils/format';
import { SECOND_OPINION_NAME, SECOND_OPINION_TEST } from '../utils/secondOpinion';
import { directionColor } from '../utils/ui';

/** The forecast the daily job saved, from its own last price on. */
function SecondOpinion({ opinion, currency }) {
  const end = opinion.points.at(-1);
  return (
    <>
      <h3 className="mt-3 border-t border-zinc-800 pt-3 text-sm font-medium text-zinc-200">{SECOND_OPINION_NAME}</h3>
      <p className="mt-1 text-sm text-zinc-200">
        {formatPrice(end.value, currency)} by {formatDay(end.date)}{end.lower != null && end.upper != null
          ? `, 80% range ${formatPrice(end.lower, currency)} to ${formatPrice(end.upper, currency)}` : ''}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
        TimesFM is an AI model from Google. It used prices up to {formatDay(opinion.asOf)}. {SECOND_OPINION_TEST}
      </p>
    </>
  );
}

/** `pricesTo` is the day of the last price used, `inputs` those of the score, `record` the answer of /accountability, `opinion` the second opinion while it is shown. */
export default function ForecastCard({ forecast, model, pricesTo, inputs, lastClose, currency, directional, record, opinion, loading, ...props }) {
  const end = forecast?.at(-1);
  const chosen = FORECAST_MODELS.find((item) => item.value === model);
  const direction = directionView(directional);
  const past = trackRecord(record?.answer, model);

  if (loading && !end) {
    return <Card title="Forecast" {...props}><p className="min-h-40 text-sm text-zinc-400">Loading…</p></Card>;
  }
  return (
    <Card title={end ? `Forecast for the next ${forecast.length} trading days` : 'Forecast'} {...props}>
      {end ? (
        <>
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold text-zinc-100">{formatPrice(end.value, currency)}</span>
            {lastClose ? (
              <span className={`text-sm font-medium ${directionColor(end.value - lastClose)}`}>{formatChange((end.value / lastClose - 1) * 100)}</span>
            ) : null}
            <span className="text-sm text-zinc-300">by {formatDay(end.date)}</span>
          </p>
          {end.lower != null && end.upper != null ? (
            <p className="mt-1 text-sm text-zinc-200">
              80% range {formatPrice(end.lower, currency)} to {formatPrice(end.upper, currency)}
            </p>
          ) : null}
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            Model: {chosen?.label ?? model}. {chosen?.description} It uses one year of daily prices up to {formatDay(pricesTo)}, whatever the chart shows.
          </p>
          <h3 className="mt-3 border-t border-zinc-800 pt-3 text-sm font-medium text-zinc-200">How it did before</h3>
          <p className="mt-1 text-sm leading-relaxed text-zinc-300">{record?.status === 'loading' ? 'Loading…' : past.text}</p>
          {past.graded > 0 ? (
            <p className="mt-1 text-xs text-zinc-400">
              {past.few ? 'That is too few to judge the model. ' : ''}A good 80% range holds the price about 8 times in 10.
            </p>
          ) : null}
        </>
      ) : <p className="text-sm text-zinc-300">{notEnoughHistory('a forecast', inputs)}</p>}
      {opinion ? <SecondOpinion opinion={opinion} currency={currency} /> : null}

      <h3 className="mt-3 border-t border-zinc-800 pt-3 text-sm font-medium text-zinc-200">Next {direction?.horizon ?? 5} trading days</h3>
      {direction ? (
        <>
          <p className="mt-1 text-sm text-zinc-200">{formatShare(direction.probUp)} chance of a rise, by a separate direction model.</p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
            {direction.record}{direction.better === false ? ' It has not beaten that simple guess.' : ''}
          </p>
        </>
      ) : <p className="mt-1 text-sm text-zinc-300">Not enough history for this estimate.</p>}
    </Card>
  );
}
