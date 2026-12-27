import { Card, RetryButton } from './Card';
import SymbolSearch from './SymbolSearch';
import { formatChange, formatPrice, formatSigned, NO_VALUE } from '../utils/format';
import { HORIZON_WORDS, myStockRows } from '../utils/home';
import { BUTTON, directionColor, FOCUS, WIDE } from '../utils/ui';
import { quotesNote, rangeInPercent } from '../utils/watchlist';

const HEAD = 'pl-2 pt-2 text-right font-medium sm:pb-2 sm:pl-4';
// A long price with a currency code goes on two lines on phones, or it would push the last column off the screen.
const CELL = 'py-1 pl-2 text-right sm:whitespace-nowrap sm:pl-4';
const FROM_SM = 'hidden sm:table-cell';
// On phones a stock is two lines, and so is the head of the table. The second lines carry their own hidden labels.
const SECOND = 'whitespace-nowrap pb-2 pl-2 text-right';

function Row({ row, showSecondOpinion, onSelect }) {
  const { symbol, status, price, changePercent, currency, range, secondOpinion, news } = row;
  const rangeText = status === 'ok' ? rangeInPercent({ forecastRange: range }) : NO_VALUE;
  return (
    <>
      <tr>
        <th scope="row" className="p-0 text-left">
          <button
            type="button"
            onClick={() => onSelect(symbol)}
            className={`min-h-10 w-full rounded-md ${symbol.length > 8 ? 'max-w-28 break-all sm:max-w-none' : 'whitespace-nowrap'} px-1 text-left font-semibold hover:text-amber-300 ${FOCUS}`}
          >
            {symbol}
          </button>
        </th>
        {status === 'ok' ? (
          <>
            <td className={CELL}>{formatPrice(price, currency)}</td>
            <td className={`${CELL} font-medium ${directionColor(changePercent)}`}>{formatChange(changePercent)}</td>
          </>
        ) : <td colSpan={2} className={`${CELL} text-xs text-zinc-300`}>{status === 'not_found' ? 'No prices any more' : 'Price not available'}</td>}
        <td className={`${CELL} ${FROM_SM}`}>{rangeText}</td>
        {showSecondOpinion ? <td className={`${CELL} ${FROM_SM}`}>{formatChange(secondOpinion)}</td> : null}
        <td className={`${CELL} ${FROM_SM}`}>{formatSigned(news)}</td>
      </tr>
      {status === 'not_found' ? null : (
        <tr className="!border-t-0 text-xs text-zinc-300 sm:hidden">
          <td className="whitespace-nowrap px-1 pb-2"><span className="sr-only">80% range </span>{rangeText}</td>
          <td className={SECOND}>{showSecondOpinion ? <><span className="sr-only">TimesFM </span>{formatChange(secondOpinion)}</> : null}</td>
          <td className={SECOND}><span className="sr-only">News </span>{formatSigned(news)}</td>
        </tr>
      )}
    </>
  );
}

/** The reader's stocks. `stocks` and `home` are what useAccountData gives for /api/home/stocks and /api/home. */
export default function MyStocks({ stocks, home, horizonDays, showSecondOpinion, message, onAdd, onSelect, onOpenTab }) {
  const { data, error, reload } = stocks;
  const horizon = HORIZON_WORDS[horizonDays];
  const lost = (part) => home.error || home.data?.missing.some((name) => name === part || name === 'watchlist');
  const lostParts = [showSecondOpinion && lost('secondOpinion') && 'TimesFM', lost('news') && 'News'].filter(Boolean).join(' and ');
  return (
    <Card title="Your stocks" aside={data?.rows.length ? <button type="button" onClick={() => onOpenTab('watchlist')} className={BUTTON}>Open list</button> : null}>
      {data && !data.rows.length ? <p className="mb-3 text-sm text-zinc-300">Add a stock you follow to see its price, its range and its news here.</p> : null}
      <div className="mb-3 max-w-md">
        <SymbolSearch label="Add by ticker or company name" placeholder="Add a ticker or company" onSelect={onAdd} />
      </div>
      <p role="status" className={message ? 'mb-3 text-sm text-zinc-200' : 'sr-only'}>{message}</p>
      {!data && !error ? <p className="min-h-20 text-sm text-zinc-400">Loading…</p> : null}
      {error ? (
        <div className="mb-3">
          <p role="alert" className="text-sm text-zinc-300">
            {data ? 'Your stocks could not be refreshed, so these are the figures from before.' : 'Your stocks could not be loaded.'} {error}
          </p>
          <RetryButton onRetry={reload} />
        </div>
      ) : null}
      {data?.rows.length ? (
        <>
          <div className={WIDE}>
            <table className="w-full text-sm text-zinc-100">
              <thead className="border-b border-zinc-800 text-xs text-zinc-400">
                <tr>
                  <th scope="col" className="px-1 pt-2 text-left font-medium sm:pb-2">Name</th>
                  <th scope="col" className={HEAD}>Price</th>
                  <th scope="col" className={HEAD}>Change</th>
                  <th scope="col" className={`${HEAD} ${FROM_SM}`}>80% range in {horizon}</th>
                  {showSecondOpinion ? <th scope="col" className={`${HEAD} ${FROM_SM}`}>TimesFM in {horizon}</th> : null}
                  <th scope="col" className={`${HEAD} ${FROM_SM}`}>News</th>
                </tr>
                <tr aria-hidden="true" className="sm:hidden">
                  <td className="px-1 pb-2">80% range, {horizon}</td>
                  <td className={SECOND}>{showSecondOpinion ? 'TimesFM' : null}</td>
                  <td className={SECOND}>News</td>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {myStockRows({ stocks: data.rows, saved: home.data?.saved, horizonDays }).map((row) => <Row key={row.symbol} row={row} showSecondOpinion={showSecondOpinion} onSelect={onSelect} />)}
              </tbody>
            </table>
          </div>
          {lostParts ? (
            <div className="mt-3">
              <p role="alert" className="text-sm text-zinc-300">{lostParts} could not be loaded.</p>
              <RetryButton onRetry={home.reload} />
            </div>
          ) : null}
          <div className="mt-3 space-y-1 text-xs leading-relaxed text-zinc-400">
            <p>{quotesNote(data)}</p>
            <p>The 80% range is where the price should be in {horizon}, 8 times in 10.</p>
            {showSecondOpinion ? <p>TimesFM is a second opinion, counted from the last price it used. It runs on weekday evenings, so a new stock has none yet, and neither has one that has just split.</p> : null}
            <p>News is the tone of a week's headlines, from −1 to +1. It needs 3 of them.</p>
          </div>
        </>
      ) : null}
    </Card>
  );
}
