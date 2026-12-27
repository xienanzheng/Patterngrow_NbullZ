import { Card, Figure } from './Card';
import { NO_PRICE, whyBlank } from '../utils/analysisText';
import { formatChange, formatCompact, formatLargeMoney, formatNumber, NO_VALUE, priceDecimals } from '../utils/format';
import { directionColor } from '../utils/ui';

const percent = (value, decimals = 1) => (Number.isFinite(value) ? `${formatNumber(value, decimals)}%` : NO_VALUE);
const count = (number, one, many) => (number > 0 ? `${number} ${number === 1 ? one : many}` : null);

const NO_VOLUME = 'Some of the volume is missing.';

/** What is wrong with the bars, in one sentence, or null when nothing is. */
function gaps({ missingVolumeBars, invalidPriceBars, widenedBars, duplicateBars }) {
  const found = [
    count(missingVolumeBars, 'bar has no volume', 'bars have no volume'),
    count(invalidPriceBars, 'bar has no complete price', 'bars have no complete price'),
    count(widenedBars, 'bar opened or closed outside its high and low, which were widened', 'bars opened or closed outside their high and low, which were widened'),
    count(duplicateBars, 'bar was sent twice', 'bars were sent twice'),
  ].filter(Boolean);
  return found.length ? `${found.join(', ')}.` : null;
}

/** Volume and risk of the bars on the chart. `compactView` leaves out what the dashboard shows beside it. */
export default function MarketResearchPanel({ research, interval = '1d', compactView = false }) {
  if (!research) return null;
  const { volume = {}, risk = {}, quality = {}, metadata = {} } = research;
  const bar = { '1d': 'session', '1wk': 'week', '1mo': 'month' }[interval] ?? 'bar';
  const problem = gaps(quality);
  // As many decimals as the price itself has.
  const atrDecimals = priceDecimals(risk.atrPercent14 ? (risk.atr14 / risk.atrPercent14) * 100 : risk.atr14);
  // `needs` is the fewest bars the figure can be worked out from.
  const blank = (value, needs, gap) => whyBlank(value, { needs, has: quality.barCount, unit: bar, gap });
  // The volume of a coin is reported in money, that of anything else in shares.
  const amount = (value) => (metadata.volumeIsMoney ? formatLargeMoney(value, metadata.currency) : formatCompact(value));
  const change = (value, bars) => ({ value: formatChange(value), className: directionColor(value), note: blank(value, bars + 1, NO_PRICE) });

  return (
    <Card title="Volume and risk">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Figure label={`Volume, latest ${bar}`} value={amount(volume.latest)} note={blank(volume.latest, 1, NO_VOLUME)} />
        <Figure
          label={`Average of the 20 ${bar}s before`}
          value={amount(volume.average20)}
          note={Number.isFinite(volume.relative20) ? `The latest is ${formatNumber(volume.relative20)} times that` : blank(volume.average20, 21, NO_VOLUME)}
        />
        <Figure
          label="More volume than"
          value={percent(volume.percentile20, 0)}
          note={Number.isFinite(volume.percentile20) ? `of those 20 ${bar}s` : blank(volume.percentile20, 21, NO_VOLUME)}
        />
        {metadata.volumeIsMoney ? null : (
          <Figure label="Close × volume" value={formatLargeMoney(volume.dollarVolume, metadata.currency)} note={blank(volume.dollarVolume, 1, volume.latest == null ? NO_VOLUME : NO_PRICE)} />
        )}
        <Figure label={`Change, 1 ${bar}`} {...change(risk.return1, 1)} />
        <Figure label={`Change, 5 ${bar}s`} {...change(risk.return5, 5)} />
        <Figure label={`Change, 20 ${bar}s`} {...change(risk.return20, 20)} />
        <Figure label="Largest fall from a peak" value={formatChange(risk.maxDrawdown)} note={blank(risk.maxDrawdown, 1, NO_PRICE) ?? 'In this period'} />
        <Figure
          label={`Average range, 14 ${bar}s (ATR)`}
          value={formatNumber(risk.atr14, atrDecimals, { fixed: true })}
          note={Number.isFinite(risk.atrPercent14) ? `${percent(risk.atrPercent14)} of the price` : blank(risk.atr14, 15, NO_PRICE)}
        />
        {compactView ? null : (
          <Figure
            label="Volatility (20 sessions, per year)"
            value={percent(risk.realizedVolatility20)}
            note={interval === '1d' ? blank(risk.realizedVolatility20, 21, NO_PRICE) : 'Shown on daily charts only.'}
          />
        )}
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">
        Changes are in price only and exclude dividends. The latest {bar} may still be trading.{problem ? ` ${problem}` : ''}
      </p>
    </Card>
  );
}
