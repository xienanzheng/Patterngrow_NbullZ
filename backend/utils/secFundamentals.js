import { createRequestCache } from './requestCache.js';

const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
const REQUEST_GAP_MS = 200; // at most 5 requests a second
const HOUR_MS = 60 * 60_000;
const FAILURE_TTL_MS = 60_000;

// A quarter's figures are replaced within 200 days even when the next report is an annual one filed late.
const MAX_PERIOD_AGE_DAYS = 200;
// Splits come with one year of prices.
const SPLIT_WINDOW_DAYS = 365;

// Totals first: a company that reports one of them may tag only part of its revenue as customer contracts.
const REVENUE_TOTALS = ['Revenues', 'RevenuesNetOfInterestExpense', 'RegulatedAndUnregulatedOperatingRevenue'];
const CONTRACT_REVENUE = [
  'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax',
];
// Not every company tags the first. The second is after preferred dividends, the third includes minority interests.
const NET_INCOME = ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic', 'ProfitLoss'];

// Companies that file 10-K reports while their US ticker is a depositary share for several ordinary shares.
// Filings count ordinary shares and the SEC data does not mark these tickers, so the list is kept by hand.
// To repeat it: search EDGAR full text for this year's 10-K filings with "each ADS represents", "per ADS" or
// "each representing ... ordinary shares", and add every company whose 10-K cover gives a ratio other than 1.
// Last done in December 2026. One ordinary share each, so left out: ARM, AUTL, BCYC, BRNS, CMPS, CNTA, EDAP,
// IMCR, NNDM, TEVA. CRTO has listed its ordinary shares directly since July 2026.
const DEPOSITARY_SHARE_CIKS = new Set([
  1651308, // ONC
  1704292, // ZLAB
  897448, // AMRN
  1479615, // SLN
  1719714, // MREO
  1613780, // DBVT
  1541157, // AKTX
  1671502, // QNRX
  1888886, // GPCR
  1494558, // AMBO
]);
// Others show up when price x shares is far above the value of the shares the public holds. Not lower: one
// owner may hold most of the shares, and the stated value can be over a year and a half old.
const MAX_FLOAT_MULTIPLE = 5;

const REASONS = {
  unavailable: 'SEC filings are unavailable right now.',
  stale: 'The latest filing is too old.',
  notFound: 'We could not find a full twelve months of this in the latest filings.',
  otherShare: 'The filing does not say whether its per-share figures are for this share class.',
  notOneShare: 'This ticker may not stand for one ordinary share of the company.',
  noShareCount: 'The filing does not give one share count for the whole company.',
  split: 'The stock has split since these figures were filed.',
  splitUnknown: 'Stock splits since the filing could not be checked.',
  noPrice: 'There is no current price.',
  noEarnings: 'Earnings per share are not above zero.',
};

const days = (from, to) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
// Company years and quarters move by up to a week (52 or 53 weeks).
const similar = (a, b) => Math.abs(a - b) <= 10;
const newestFirst = (a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed);

/** The last twelve months of one reported measure: its value, last day, and the oldest filing it rests on. */
function trailingPeriod(facts) {
  // Later filings restate earlier ones, so the newest filing wins for each period.
  const periods = facts
    .filter((fact) => fact.start && Number.isFinite(fact.val))
    .sort(newestFirst);
  const length = ({ start, end }) => days(start, end);
  const end = periods[0]?.end;

  const annual = periods.find((period) => length(period) >= 350 && length(period) <= 380);
  if (!annual) return null;
  if (annual.end === end) return { value: annual.val, end, filed: annual.filed };

  const current = periods.find((period) => period.end === end && similar(days(annual.end, period.start), 0));
  const prior = current && periods.find((period) => (
    similar(days(annual.start, period.start), 0) && similar(length(period), length(current))
  ));
  if (!prior) return null;
  return {
    value: Number((annual.val + current.val - prior.val).toFixed(4)),
    end,
    filed: [annual.filed, current.filed, prior.filed].sort()[0],
  };
}

/** Last full year + this year so far − the same months of last year. `null` when one of them is missing. */
export function trailingTwelveMonths(facts) {
  return trailingPeriod(facts)?.value ?? null;
}

let nextStart = 0;

async function secJson(url, { missing } = {}) {
  const wait = nextStart - Date.now();
  nextStart = Math.max(nextStart, Date.now()) + REQUEST_GAP_MS;
  if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
  const response = await fetch(url, {
    // The SEC asks automated clients to say who they are. The contact must not follow a redirect elsewhere.
    headers: { Accept: 'application/json', 'User-Agent': `PatternGrow ${process.env.SEC_CONTACT.trim()}` },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404 && missing !== undefined) return missing;
  if (!response.ok) throw Object.assign(new Error('SEC request failed'), { status: response.status });
  return response.json();
}

async function loadCompanies() {
  const companies = new Map();
  const seen = new Set();
  Object.values(await secJson(TICKERS_URL)).forEach(({ cik_str: cik, ticker }) => {
    // A company's common stock comes first; its other classes, preferred shares and notes follow.
    // BRK-A and BRK-B report one set of per-share figures, so a class suffix never counts as the main share.
    if (!companies.has(ticker)) companies.set(ticker, { cik, mainShare: !seen.has(cik) && !ticker.includes('-') });
    seen.add(cik);
  });
  if (!companies.size) throw new Error('Empty ticker list');
  return companies;
}

/** Only what the page needs: the raw answer is several megabytes. `null` without a 10-K or 10-Q. */
async function loadReport(cik) {
  const data = await secJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, '0')}.json`, { missing: null });
  const facts = (group, concept, unit) => (data?.facts?.[group]?.[concept]?.units?.[unit] ?? [])
    .filter(({ form }) => /^10-[KQ]T?(\/A)?$/.test(form));
  const dollars = (concept) => facts('us-gaap', concept, 'USD');

  const earningsPerShare = facts('us-gaap', 'EarningsPerShareDiluted', 'USD/shares');
  const netIncomes = NET_INCOME.map(dollars);
  const revenues = [...REVENUE_TOTALS, ...CONTRACT_REVENUE].map((concept) => [concept, dollars(concept)]);

  const latest = [earningsPerShare, ...netIncomes, ...revenues.map(([, list]) => list)].flat().sort(newestFirst)[0];
  if (!latest) return null;

  // Companies change the tags they use, so a measure counts only if it reaches the latest filing.
  const trailing = (list) => {
    const period = trailingPeriod(list);
    return period?.end === latest.end ? period : null;
  };
  // Banks tag their fees as customer contracts and often no total.
  const isBank = dollars('NoninterestIncome').some(({ accn }) => accn === latest.accn);
  const revenue = revenues
    .filter(([concept]) => !isBank || REVENUE_TOTALS.includes(concept))
    .map(([, list]) => trailing(list)).find(Boolean);

  const counts = facts('dei', 'EntityCommonStockSharesOutstanding', 'shares').filter(({ accn }) => accn === latest.accn);
  const oneCount = new Set(counts.map(({ val }) => val)).size === 1 && counts[0].val > 0;

  return {
    earningsPerShare: trailing(earningsPerShare),
    netIncome: netIncomes.map(trailing).find(Boolean) ?? null,
    revenue: revenue ?? null,
    shares: oneCount ? { value: counts[0].val, asOf: counts[0].end } : null,
    // Annual reports state it. A subsidiary with listed notes reports 0: its parent holds every share.
    publicFloat: facts('dei', 'EntityPublicFloat', 'USD').sort(newestFirst)[0]?.val,
    filing: {
      form: latest.form,
      periodEnd: latest.end,
      filed: latest.filed,
      url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${latest.accn.replaceAll('-', '')}/${latest.accn}-index.htm`,
    },
  };
}

const companyCache = createRequestCache({ maxEntries: 1 });
const reportCache = createRequestCache({ maxEntries: 500 });

/** `undefined` means the SEC could not be read; that answer is kept for a minute only. */
function load(cache, key, loader, ttlMs) {
  return cache(key, async () => {
    try {
      return await loader();
    } catch (error) {
      // Not error.message: a rejected header quotes the contact address.
      console.warn('SEC filings unavailable:', error.status ?? error.name);
      return undefined;
    }
  }, (value) => (value === undefined ? FAILURE_TTL_MS : ttlMs));
}

function splitProblem(filed, today, splits) {
  if (!splits || days(filed, today) > SPLIT_WINDOW_DAYS) return REASONS.splitUnknown;
  // A filing from the day of the split may use either basis.
  return splits.some(({ date }) => date.slice(0, 10) >= filed) && REASONS.split;
}

/**
 * Figures from a company's own 10-K and 10-Q reports, in US dollars. Expects a normalised symbol and the
 * splits of the past year. Never rejects. `null` when SEC_CONTACT is unset or the SEC has no such report
 * for the ticker; otherwise a blank figure has its cause in `reasons`.
 */
export async function getSecFundamentals(symbol, { price, splits }) {
  if (!process.env.SEC_CONTACT?.trim()) return null;
  const companies = await load(companyCache, 'tickers', loadCompanies, 24 * HOUR_MS);
  const company = companies?.get(symbol);
  if (companies && !company) return null;
  const report = company && await load(reportCache, company.cik, () => loadReport(company.cik), 12 * HOUR_MS);
  if (report === null) return null;

  const { earningsPerShare: eps, netIncome, revenue, shares, publicFloat, filing = null } = report ?? {};
  const today = new Date().toISOString().slice(0, 10);
  const problem = (!report && REASONS.unavailable)
    || (days(filing.periodEnd, today) > MAX_PERIOD_AGE_DAYS && REASONS.stale);
  const perShareProblem = problem || (!company.mainShare && REASONS.otherShare);
  const noPrice = !(price > 0) && REASONS.noPrice;

  const notOneShare = (DEPOSITARY_SHARE_CIKS.has(company?.cik) || publicFloat === 0
    || price * shares?.value > MAX_FLOAT_MULTIPLE * publicFloat) && REASONS.notOneShare;

  // Splits come first: they also move price x shares away from the public's holding.
  const epsProblem = perShareProblem || (!eps && REASONS.notFound) || splitProblem(eps.filed, today, splits) || notOneShare;
  const problems = {
    marketCap: perShareProblem || (!shares && REASONS.noShareCount) || splitProblem(shares.asOf, today, splits)
      || notOneShare || noPrice,
    trailingEps: epsProblem,
    trailingPE: epsProblem || noPrice || (eps.value <= 0 && REASONS.noEarnings),
    totalRevenue: problem || (!revenue && REASONS.notFound),
    netIncome: problem || (!netIncome && REASONS.notFound),
  };
  return {
    marketCap: problems.marketCap ? null : price * shares.value,
    trailingEps: problems.trailingEps ? null : eps.value,
    trailingPE: problems.trailingPE ? null : price / eps.value,
    totalRevenue: problems.totalRevenue ? null : revenue.value,
    netIncome: problems.netIncome ? null : netIncome.value,
    filing,
    reasons: Object.fromEntries(Object.entries(problems).filter(([, reason]) => reason)),
  };
}
