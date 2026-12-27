// The signal score with the news added. It is shown beside the score and used nowhere else:
// alerts, tests of the score and the scan are about prices only.
import { formatDay } from './format.js';
import { headlineSpan } from './news.js';

const WEIGHT = 0.1; // the most the news can move the score
const round = (value) => Math.round(value * 1000) / 1000;

/** The score moved by up to a tenth, or null when either part is missing. */
export function withNews(score, sentiment) {
  if (!Number.isFinite(score) || !Number.isFinite(sentiment)) return null;
  return round(Math.min(1, Math.max(-1, score + WEIGHT * sentiment)));
}

/**
 * What the page says about the news: `{ score, change, headlines }`, or `{ missing }` with the reason, or null
 * without a score to add it to or an answer yet. `saved` is the answer of /news-sentiment.
 */
export function newsScoreView(score, saved) {
  if (!Number.isFinite(score) || !saved) return null;
  const { status, sentiment, articleCount, asOf, headlinesFrom, headlinesTo } = saved;
  if (status === 'not_enough') return { missing: `No news score: it needs 3 headlines in a week and there ${articleCount === 1 ? 'was 1' : `were ${articleCount}`}.` };
  if (status === 'stale') return { missing: `No news score: the last one is from ${formatDay(asOf)}.` };
  const total = status === 'ok' ? withNews(score, sentiment) : null;
  // 'missing' also covers a table the server could not read, so this does not say that none was saved.
  if (total == null) return { missing: 'No news score for this stock right now.' };
  return {
    score: total,
    change: round(total - score),
    headlines: headlinesFrom && headlinesTo
      ? headlineSpan(articleCount, headlinesFrom, headlinesTo)
      : `${articleCount} headlines from the week to ${formatDay(asOf)}`,
  };
}
