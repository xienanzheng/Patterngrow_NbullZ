// What My page shows first, the rows of the reader's stocks, and what they hold.
import { formatChange, formatDay, formatMoment, formatNumber } from './format.js';
import { fitsPrices } from './secondOpinion.js';

export const HORIZON_WORDS = { 5: '1 week', 20: '1 month', 60: '3 months' };
/** For example "3 month call". */
export const callName = (horizonDays) => `${HORIZON_WORDS[horizonDays].replace('months', 'month')} call`;

const DAY_MS = 86_400_000;
const MOST_LINES = 5;
const NEAR_DAYS = 3;
// A move stands out from this size in percent, and from this many usual days of the stock itself.
const BIG_MOVE = 2;
const USUAL_DAYS = 2.5;

/** The weekdays after one date up to another. The browser does not know the exchanges' holidays, so they count too. */
function weekdaysBetween(from, to) {
  let count = 0;
  for (let time = Date.parse(from) + DAY_MS; time <= Date.parse(to); time += DAY_MS) {
    if (![0, 6].includes(new Date(time).getUTCDay())) count += 1;
  }
  return count;
}

// For a stock that has stopped trading, the last change stays the same for months. It is no news then.
function hasMoved({ changePercent, usualMovePercent, asOf }, today) {
  if (changePercent == null || usualMovePercent == null || weekdaysBetween(asOf.slice(0, 10), today) > NEAR_DAYS) return false;
  return Math.abs(changePercent) >= Math.max(BIG_MOVE, USUAL_DAYS * usualMovePercent);
}

// `asOf` is in UTC, where the next day begins on an evening in the US. Coins trade then.
const moveText = ({ changePercent, usualMovePercent, asOf }, today) => `Moved ${formatChange(changePercent)} ${
  asOf.slice(0, 10) >= today ? 'today' : 'on its last trading day'}. A usual day is about ${formatNumber(usualMovePercent, 2, { fixed: true })}%.`;

/**
 * The stocks to look at first: one line each, five at most. `today` is the reader's date. The words of an alert are
 * left out because they can hold a score, which is never a reason here.
 */
export function attentionList({ stocks, alerts, predictions, today }) {
  const ending = predictions
    .filter(({ status, targetDate }) => status === 'open' && weekdaysBetween(today, targetDate) <= NEAR_DAYS)
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate));
  const moved = stocks
    .filter((stock) => hasMoved(stock, today))
    .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
  const lines = [
    ...alerts.map(({ symbol, triggeredAt }) => ({ symbol, reason: `An alert went off ${formatMoment(triggeredAt)}.` })),
    ...ending.map(({ symbol, horizonDays, targetDate }) => ({
      symbol, reason: `Your ${callName(horizonDays)} ends ${formatDay(targetDate)}.`,
    })),
    ...moved.map((stock) => ({ symbol: stock.symbol, reason: moveText(stock, today) })),
    ...stocks.filter(({ status }) => status === 'not_found').map(({ symbol }) => ({ symbol, reason: 'No prices any more.' })),
  ];
  return lines.filter(({ symbol }, i) => lines.findIndex((line) => line.symbol === symbol) === i).slice(0, MOST_LINES);
}

const percentFrom = (start, end) => (end / start - 1) * 100;

/**
 * One row for each stock of /api/home/stocks, with what /api/home has `saved` for it. The range is in percent from the
 * price, and the second opinion from its own last close. What is missing is null.
 */
export function myStockRows({ stocks, saved, horizonDays }) {
  return stocks.map(({ symbol, status, price, changePercent, currency, ranges }) => {
    const { secondOpinion, news } = saved?.[symbol] ?? {};
    const expected = secondOpinion?.points[horizonDays]?.value;
    return {
      symbol,
      status,
      price,
      changePercent,
      currency,
      range: ranges ? {
        lowerPercent: percentFrom(price, ranges[horizonDays].lower), upperPercent: percentFrom(price, ranges[horizonDays].upper),
      } : null,
      secondOpinion: expected != null && fitsPrices(secondOpinion, { lastClose: price }) ? percentFrom(secondOpinion.lastClose, expected) : null,
      news: news?.sentiment ?? null,
    };
  });
}

// By the ID that the server gives them.
const BROKERS = { alpaca: 'Alpaca', snaptrade: 'SnapTrade', moomoo: 'moomoo', ibkr: 'Interactive Brokers' };

/**
 * Whether the positions typed on the Portfolio tab count, by the answer of /api/broker/holdings: while every connected account
 * is a practice one, or there is none. A broker with a problem and no account here may have a real one, unless the server
 * knows that it is for practice.
 */
export const countsTyped = ({ accounts, problems }) => accounts.every(({ isPaper }) => isPaper)
  && problems.every(({ broker, isPaper }) => isPaper === true || accounts.some((account) => account.broker === broker));

/**
 * Whether two holdings can be added up. Not over two currencies, and not practice money with real money. Without a ticker
 * nobody knows whether they are the same stock.
 */
const isSame = (a, b) => Boolean(a.symbol) && a.symbol === b.symbol && a.currency === b.currency && a.isPaper === b.isPaper;

const plus = (a, b) => (a == null || b == null ? null : a + b);

/** One row for each stock, added up over accounts and purchases. */
function addUp(holdings) {
  const rows = [];
  for (const holding of holdings) {
    const { symbol, name, quantity, value, gain, currency, isPaper } = holding;
    const same = rows.find((row) => isSame(row, holding));
    if (same) Object.assign(same, { quantity: plus(same.quantity, quantity), value: plus(same.value, value), gain: plus(same.gain, gain) });
    else rows.push({ symbol, name, quantity, value, gain, currency, isPaper });
  }
  return rows;
}

const notInTotal = (count, one, many) => (count
  ? `${count} ${count === 1 ? `holding ${one}, so it is` : `holdings ${many}, so they are`} not in the total.` : null);

const NO_BROKER = { accounts: [], positions: [], omitted: 0, problems: [] };

/**
 * What the reader holds, from what getHoldings gives: at the connected brokers, or as typed on the Portfolio tab. Practice
 * money comes last. The total is of the others in US dollars, or of the practice accounts when there is nothing else. `notes`
 * say what is missing or may be wrong. `typedNote` says that typed positions do not count beside a real account, or is null.
 */
export function holdingsView({ broker: atBrokers, typed, failure }) {
  const broker = atBrokers ?? NO_BROKER;
  const typedRows = countsTyped(broker) ? typed?.rows ?? [] : [];
  const accountOf = (position) => broker.accounts.find((account) => account.broker === position.broker && account.id === position.accountId);
  const holdings = [
    ...typedRows.map(({ symbol, shares, value, pnl, currency }) => ({ symbol, name: null, quantity: shares, value, gain: pnl, currency, isPaper: false })),
    ...broker.positions.map((position) => ({ ...position, isPaper: accountOf(position).isPaper })),
  ];
  const all = addUp(holdings);
  const [real, practice] = [all.filter(({ isPaper }) => !isPaper), all.filter(({ isPaper }) => isPaper)];
  const counted = real.length ? real : practice;
  const inDollars = counted.filter(({ currency }) => currency === 'USD');
  const priced = inDollars.filter(({ value }) => value != null);
  // Without a value, although another account has one for the same stock.
  const partly = inDollars.filter((row) => row.value == null && holdings.some((holding) => isSame(holding, row) && holding.value != null));
  const { accounts, omitted, problems } = broker;
  const hasReal = accounts.some(({ isPaper }) => !isPaper) || problems.some(({ isPaper }) => isPaper === false);
  // The Portfolio tab has the whole notice under each of them: a split since they were typed, or a cost in pence.
  const doubtful = [...new Set(typedRows.filter((row) => row.splitNotice || row.costNotice).map(({ symbol }) => symbol))];
  return {
    source: typedRows.length ? 'typed' : accounts.length + problems.length ? 'broker' : 'none',
    total: priced.length ? priced.reduce((sum, { value }) => sum + value, 0) : null,
    currency: 'USD',
    rows: [...real, ...practice],
    notes: [
      failure ? `${atBrokers ? 'Positions typed on the Portfolio tab could not be loaded, so any that you have are missing here.'
        : 'What you hold at a connected broker could not be checked, so this is only what you typed on the Portfolio tab.'} ${failure}` : null,
      ...new Set(problems.map(({ broker: id, message }) => `The holdings at ${BROKERS[id]} are not all here. ${message}`)), // one for each kind of money
      practice.length ? (real.length ? 'Practice accounts are listed last and are not in the total.' : 'This is practice money.') : null,
      doubtful.length ? `The shares or cost you typed for ${doubtful.join(', ')} may be wrong, and so may the figures here. Open portfolio to check.` : null,
      notInTotal(counted.length - inDollars.length, 'is not given in US dollars', 'are not given in US dollars'),
      notInTotal(partly.length, 'has no value from one of your accounts', 'have no value from one of your accounts'),
      notInTotal(inDollars.length - priced.length - partly.length, 'has no price right now', 'have no price right now'),
      omitted ? `${omitted} other ${omitted === 1 ? 'holding is' : 'holdings are'} not shown here, so this is not everything in your accounts.` : null,
    ].filter(Boolean),
    typedNote: hasReal ? 'Positions typed on the Portfolio tab are not counted here while a real account is connected.' : null,
  };
}

/** The saved symbols as one text, whatever the order of the `rows`. Null until the list has loaded. */
export const symbolsOf = (rows) => rows && rows.map(({ symbol }) => symbol).sort().join(' ');

const SAVED_PARTS = ['secondOpinion', 'news']; // of each stock, in `saved` of /api/home

/** Whether an answer of /api/home has a part. Without the watchlist it has nothing that is saved for its stocks. */
const hasPart = ({ missing }, part) => !missing.includes(part) && !(SAVED_PARTS.includes(part) && missing.includes('watchlist'));

/** Whether it has the part as it is now, and not from an answer before. */
const isFresh = (data, part) => hasPart(data, part) && !data.kept?.includes(part);

/**
 * An answer of /api/home that is `missing` some parts keeps those of the answer `before`, as far as that one had them, and
 * names them in `kept`. Every other answer stays as it is.
 */
export function keepEarlier(before, answer) {
  if (!before || !answer.missing?.length) return answer;
  const lost = ['visit', 'alerts', ...SAVED_PARTS].filter((part) => !hasPart(answer, part));
  const kept = lost.filter((part) => hasPart(before, part));
  const from = (part) => (kept.includes(part) ? before : answer);
  const symbols = Object.keys((answer.missing.includes('watchlist') ? before : answer).saved);
  return {
    since: from('visit').since,
    alerts: from('alerts').alerts,
    saved: Object.fromEntries(symbols.map((symbol) => [
      symbol, Object.fromEntries(SAVED_PARTS.map((part) => [part, from(part).saved[symbol]?.[part] ?? null])),
    ])),
    missing: lost.filter((part) => !kept.includes(part)),
    kept,
  };
}

/** Which days the alerts are from. Without the time of the visit the server looks back 7 days. */
export function periodText({ since, missing, kept = [] }) {
  if (!since) return `${missing.includes('visit') ? 'The time of your last visit could not be loaded' : 'This is your first visit'}, so this covers the last 7 days.`;
  const isWeek = kept.includes('visit') && !kept.includes('alerts');
  return `Your last visit was ${formatMoment(since)}.${isWeek ? ' This covers the last 7 days.' : ''}`;
}

/**
 * How far a visit to My page is, as `{ before, seen }`, now that the page is `shown` or not and /api/home has given `data`.
 * One opening is seen once: when an answer to it has come, with the newest alerts. What was there `before` it does not count.
 */
export function visitAfter({ before, seen }, { shown, data }) {
  if (!shown) return { before: data, seen: false };
  return { before, seen: seen || (data !== before && isFresh(data, 'alerts')) };
}

// The three requests of the page, as `{ data, error }`: `data` is null until it arrives, and stays when a later one fails.
const hasAlerts = ({ data }) => Boolean(data) && hasPart(data, 'alerts');

/**
 * Whether the reader has a stock, a call or an alert. An account counts as in use when that could not be read, and not
 * yet while it is loading.
 */
export function isInUse({ home, stocks, predictions }) {
  if (home.error || stocks.error || predictions.error || (home.data && !hasAlerts(home))) return true;
  // `saved` names the stocks long before their prices are there.
  return [home.data?.alerts, Object.keys(home.data?.saved ?? {}), stocks.data?.rows, predictions.data?.rows].some((list) => list?.length);
}

/** Says that a load failed. With figures on the page from before, it is only the refresh that did. */
export const failedText = (what, hasFigures) => `${what} could not be ${hasFigures ? 'refreshed, so what you see is from before' : 'loaded'}.`;

/** What attentionList did not have, so that an empty list is not taken for good news. Empty when it had everything. */
export function uncheckedText({ home, predictions, stocks }) {
  const failed = [
    { name: 'alerts', failed: home.error || (home.data && !isFresh(home.data, 'alerts')), old: hasAlerts(home) },
    { name: 'your calls', failed: predictions.error, old: predictions.data },
    { name: 'prices', failed: stocks.error, old: stocks.data },
    { name: 'some prices', failed: !stocks.error && stocks.data?.rows.some(({ status }) => status === 'unavailable') },
  ].filter((part) => part.failed);
  const names = (parts) => parts.map(({ name }) => name).join(', ');
  const [old, lost] = [failed.filter((part) => part.old), failed.filter((part) => !part.old)];
  return [
    lost.length ? `Could not be checked: ${names(lost)}.` : null,
    old.length ? `Could not be refreshed, so what you see is from before: ${names(old)}.` : null,
  ].filter(Boolean).join(' ');
}

/** The same for what /api/home has saved for the stocks: the second opinion where it is shown, and the news. */
export function savedProblem({ data, error }, showSecondOpinion) {
  if (!data && !error) return '';
  const parts = [...(showSecondOpinion ? [['secondOpinion', 'TimesFM']] : []), ['news', 'News']];
  const names = (list) => list.map(([, name]) => name).join(' and ');
  const lost = parts.filter(([part]) => !data || !hasPart(data, part));
  const old = parts.filter((part) => !lost.includes(part) && (error || !isFresh(data, part[0])));
  return [lost.length ? failedText(names(lost), false) : null, old.length ? failedText(names(old), true) : null].filter(Boolean).join(' ');
}
