import { useEffect, useState } from 'react';
import { Card } from './Card';
import { getNewsSentiment } from '../services/api';
import { hasOwnWeights, scoreView } from '../utils/analysisText';
import { newsScoreView } from '../utils/newsAdjustment';
import { directionColor } from '../utils/ui';
import { formatDay, formatMoment, formatSigned } from '../utils/format';

/** The score's place between −1 and +1. The number next to it says the same in text. */
function ScoreAxis({ score }) {
  return (
    <div aria-hidden="true" className="mt-3">
      <div className="relative h-1.5 rounded-full bg-zinc-800">
        <span className="absolute left-1/2 top-1/2 h-3 w-px -translate-y-1/2 bg-zinc-500" />
        <span
          className={`absolute inset-y-0 ${score < 0 ? 'bg-red-400' : 'bg-emerald-400'}`}
          style={score < 0 ? { right: '50%', width: `${-score * 50}%` } : { left: '50%', width: `${score * 50}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between text-xs text-zinc-400"><span>−1</span><span>0</span><span>+1</span></div>
    </div>
  );
}

function Parts({ title, parts }) {
  if (!parts.length) return null;
  return (
    <div>
      <h3 className="text-xs text-zinc-400">{title}</h3>
      <ul className="mt-1 space-y-1">
        {parts.map(({ key, text, amount }) => (
          <li key={key} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-zinc-200">{text}</span>
            {amount ? <span className={`shrink-0 font-medium ${directionColor(amount)}`}>{formatSigned(amount)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The score with the news of the last week added, on a line of its own. It stays while it is loaded again. */
function NewsLine({ symbol, score, refresh, accessToken }) {
  const [answer, setAnswer] = useState(null); // { symbol, saved } or { symbol, failed }
  useEffect(() => {
    const controller = new AbortController();
    getNewsSentiment(symbol, { signal: controller.signal, token: accessToken })
      .then((saved) => setAnswer({ symbol, saved }))
      .catch(() => { if (!controller.signal.aborted) setAnswer({ symbol, failed: true }); });
    return () => controller.abort();
  }, [symbol, refresh, accessToken]);
  const { saved, failed } = answer?.symbol === symbol ? answer : {};
  const view = newsScoreView(score, saved);
  if (!view && !failed) return null;
  return (
    <p className="mt-2 text-xs leading-relaxed text-zinc-400">
      {failed ? 'The news score could not be loaded.' : view.missing ?? (
        <>
          <span className="font-medium text-zinc-200">With news: {formatSigned(view.score)}</span> (news {formatSigned(view.change)}, {view.headlines})
        </>
      )}
    </p>
  );
}

/** `refresh` is a number: when it changes, the news score is asked for again. */
export default function ScoreCard({ symbol, conviction, calculatedAt, pricesTo, refresh = 0, accessToken, loading, ...props }) {
  const view = scoreView(conviction);
  return (
    <Card title="Signal score" aside={<span className="text-xs text-zinc-400">−1 to +1</span>} {...props}>
      {loading && !conviction ? <p className="min-h-40 text-sm text-zinc-400">Loading…</p> : view.missing ? (
        <p className="text-sm text-zinc-300">{view.missing}</p>
      ) : (
        <>
          <p className="flex items-baseline gap-2">
            <span className={`text-3xl font-semibold ${directionColor(conviction.label === 'Neutral' ? 0 : conviction.score)}`}>{formatSigned(conviction.score)}</span>
            <span className="text-base font-medium text-zinc-100">{conviction.label}</span>
          </p>
          <ScoreAxis score={conviction.score} />
          <NewsLine symbol={symbol} score={conviction.score} refresh={refresh} accessToken={accessToken} />
          <div className="mt-3 space-y-3">
            <Parts title="Pushed it up" parts={view.up} />
            <Parts title="Pushed it down" parts={view.down} />
            <Parts title="No effect" parts={view.neutral} />
          </div>
          <p className="mt-3 border-t border-zinc-800 pt-2 text-xs leading-relaxed text-zinc-300">
            This describes how the price has moved. In our test of 112 stocks since 2022, stocks rated Buy did not reliably do better afterwards than stocks rated Sell.
          </p>
          {hasOwnWeights(conviction) ? (
            <p className="mt-1 text-xs leading-relaxed text-amber-200">With your own weights. The watchlist, alerts and daily summary use the standard ones.</p>
          ) : null}
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
            Calculated {formatMoment(calculatedAt)} from one year of daily prices up to {formatDay(pricesTo)}.
          </p>
        </>
      )}
    </Card>
  );
}
