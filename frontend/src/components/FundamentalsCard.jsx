import { useEffect, useState } from 'react';
import { Card, Figure, RetryButton } from './Card';
import { getCompanyDetails, getFundamentals } from '../services/api';
import { afterAnswer, afterFailure, companyView } from '../utils/companyFigures';
import { formatDay, formatLargeMoney, formatNumber, formatPrice } from '../utils/format';
import { BUTTON, FOCUS } from '../utils/ui';

// The padding makes the link easy to tap and does not move the lines around it.
const LINK = `py-3 text-amber-300 underline decoration-amber-300/40 underline-offset-2 hover:decoration-amber-300 ${FOCUS}`;

const STATEMENT_ROWS = [
  ['Revenue', 'revenue'], ['Gross profit', 'grossProfit'], ['Net income', 'netIncome'], ['Earnings per share', 'basicEps'],
  ['Cash from operations', 'operatingCashFlow'], ['Capital spending', 'capEx'], ['Free cash flow', 'freeCashFlow'], ['Cash', 'cash'],
  ['Total assets', 'totalAssets'], ['Total liabilities', 'totalLiabilities'], ['Long-term debt', 'longTermDebt'], ['Equity', 'shareholderEquity'],
];

function Statements({ quarters, currency }) {
  return (
    <div role="region" aria-label="Quarterly accounts" tabIndex={0} className={`overflow-x-auto ${FOCUS}`}>
      <table className="w-full min-w-[32rem] text-sm">
        <caption className="pb-2 text-left text-xs text-zinc-400">Last {quarters.length} quarters{currency ? `, in ${currency}` : ''}</caption>
        <thead className="text-xs text-zinc-400">
          <tr className="border-b border-zinc-800">
            <th scope="col" className="py-2 pr-4 text-left font-medium">Quarter to</th>
            {quarters.map((quarter) => <th key={quarter.date} scope="col" className="py-2 pl-4 text-right font-medium">{formatDay(quarter.date)}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800 text-zinc-200">
          {STATEMENT_ROWS.filter(([, key]) => quarters.some((quarter) => quarter[key] != null)).map(([label, key]) => (
            <tr key={key}>
              <th scope="row" className="py-1.5 pr-4 text-left font-normal text-zinc-300">{label}</th>
              {quarters.map((quarter) => (
                <td key={quarter.date} className="py-1.5 pl-4 text-right">{key === 'basicEps' ? formatPrice(quarter[key]) : formatLargeMoney(quarter[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function About({ company }) {
  const site = /^https?:\/\//.test(company.homepage ?? '') && URL.canParse(company.homepage) ? new URL(company.homepage) : null;
  const facts = [
    company.sic, company.exchange ? `Listed on ${company.exchange}${company.listDate ? ` since ${formatDay(company.listDate)}` : ''}` : null,
    company.employees ? `${formatNumber(Number(company.employees), 0)} employees` : null,
  ].filter(Boolean);
  return (
    <div className="text-sm leading-relaxed text-zinc-300">
      <p className="max-w-prose">{company.description}</p>
      {facts.length ? <p className="mt-2 text-xs text-zinc-400">{facts.join('. ')}.</p> : null}
      {site ? <p className="mt-1 text-xs"><a href={site.href} target="_blank" rel="noopener noreferrer" className={LINK}>{site.hostname}</a></p> : null}
    </div>
  );
}

/** `refresh` is a number: when it changes, the figures are asked for again. */
export default function FundamentalsCard({ symbol, refresh = 0 }) {
  const [answer, setAnswer] = useState(null); // { symbol, request, data, error }
  const [company, setCompany] = useState(null); // { symbol, details }
  const [tries, setTries] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const request = `${symbol} ${refresh} ${tries}`;

  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;
    getCompanyDetails(symbol)
      .then((res) => { if (!cancelled) setCompany({ symbol, details: res?.details ?? null }); })
      .catch(() => {}); // a description is a bonus; without one, nothing is said
    return () => { cancelled = true; };
  }, [symbol]);

  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;
    getFundamentals(symbol)
      .then((res) => { if (!cancelled) setAnswer((previous) => afterAnswer(previous, { symbol, request }, res?.fundamentals ?? null)); })
      .catch(() => { if (!cancelled) setAnswer((previous) => afterFailure(previous, { symbol, request })); });
    return () => { cancelled = true; };
  }, [symbol, request]);

  if (!symbol) return null;
  // Figures of this stock stay, dimmed, while they are loaded again and after that failed.
  const busy = answer?.request !== request;
  if (busy && !(answer?.symbol === symbol && answer.data)) return <Card title="Company figures"><p className="min-h-20 text-sm text-zinc-400">Loading…</p></Card>;
  const failed = !busy && answer.error;
  const failure = failed ? (
    <>
      <p role="alert" className="text-sm text-zinc-300">
        {answer.data ? 'Company figures could not be refreshed. These are from the last time it worked.' : 'Company figures could not be loaded.'}
      </p>
      <RetryButton onRetry={() => setTries((count) => count + 1)} />
    </>
  ) : null;
  if (failed && !answer.data) return <Card title="Company figures">{failure}</Card>;

  const { data } = answer;
  const view = companyView(data);
  const about = company?.symbol === symbol && company.details?.description ? company.details : null;
  const quarters = data?.quarterlyResults ?? [];
  const hasMore = view.more.length > 0 || Boolean(about) || quarters.length > 0;

  return (
    <Card title="Company figures" aria-busy={busy}>
      {failure ? <div className="mb-4">{failure}</div> : null}
      <div className={`transition-opacity ${busy || failed ? 'opacity-50' : ''}`}>
        {view.empty ? <p className="text-sm text-zinc-300">No company figures were found for {symbol}.</p> : null}
        {view.reason ? <p className="mb-3 text-sm text-zinc-300">Market cap, P/E, earnings and revenue are not available. {view.reason}</p> : null}
        {view.figures.length ? (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            {view.figures.map(({ key, ...item }) => <Figure key={key} {...item} />)}
          </dl>
        ) : null}

        {expanded ? (
          <div className="mt-4 space-y-4 border-t border-zinc-800 pt-4">
            {view.more.length ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
                {view.more.map(({ key, ...item }) => <Figure key={key} {...item} />)}
              </dl>
            ) : null}
            {view.missing.length && !view.empty ? <p className="text-xs leading-relaxed text-zinc-400">Not available for {symbol}: {view.missing.join(', ')}.</p> : null}
            {quarters.length ? <Statements quarters={quarters} currency={data.financialCurrency} /> : null}
            {about ? <About company={about} /> : null}
          </div>
        ) : null}

        {view.origin.length ? (
          <p className="mt-3 text-xs leading-relaxed text-zinc-400">
            {view.origin.map(({ text, url }) => (
              <span key={text}>{text}{url ? <> <a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>Open the report</a>.</> : null} </span>
            ))}
          </p>
        ) : null}
        {hasMore ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((shown) => !shown)} className={`mt-3 ${BUTTON}`}>
            {expanded ? 'Show less' : 'Show more'}
          </button>
        ) : null}
      </div>
    </Card>
  );
}
