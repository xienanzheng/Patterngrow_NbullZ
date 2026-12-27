import { Card, Figure } from './Card';
import { NO_PRICE, whyBlank } from '../utils/analysisText';
import { formatNumber } from '../utils/format';

const tenths = (value) => formatNumber(value, 1, { fixed: true });

const NO_ADX = 'Needs 28 bars with a moving price.';

// The limits the signal score uses: a trend counts from ADX 25.
function trendWord({ adx, plusDI, minusDI }) {
  if (adx == null) return { word: '--', note: NO_ADX };
  if (adx < 20) return { word: 'No clear trend' };
  if (adx < 25) return { word: 'Weak trend' };
  if (plusDI == null || minusDI == null || plusDI === minusDI) return { word: 'Strong trend' };
  return plusDI > minusDI
    ? { word: 'Strong trend upward', className: 'text-emerald-400' }
    : { word: 'Strong trend downward', className: 'text-red-400' };
}

function volatilityWord(volatility) {
  if (volatility < 15) return 'Low';
  if (volatility < 30) return 'Moderate';
  return volatility < 50 ? 'Elevated' : 'High';
}

/** Trend from the bars on the chart; volatility from the server, which gives it for daily bars only. */
export default function RegimePanel({ indicatorSnapshots, research, interval }) {
  const volatility = research?.risk?.realizedVolatility20;
  const adx = indicatorSnapshots?.adx ?? {};
  const trend = trendWord(adx);
  return (
    <Card title="Trend and volatility">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Figure label="Trend" value={trend.word} note={trend.note} className={trend.className} />
        <Figure
          label="Trend strength (ADX, 14 bars)"
          value={tenths(adx.adx)}
          note={adx.adx == null ? NO_ADX : `Upward ${tenths(adx.plusDI)}, downward ${tenths(adx.minusDI)}`}
        />
        <Figure
          label="Volatility (20 sessions, per year)"
          value={volatility == null ? '--' : `${tenths(volatility)}%`}
          note={volatility != null ? volatilityWord(volatility) : interval === '1d' ? whyBlank(volatility, { needs: 21, has: research?.quality?.barCount ?? 0, unit: 'session', gap: NO_PRICE }) : 'Shown on daily charts only.'}
        />
      </dl>
    </Card>
  );
}
