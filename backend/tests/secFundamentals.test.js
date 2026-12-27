import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../utils/rateLimits.js', () => {
  const pass = (_req, _res, next) => next();
  return { publicLimiter: pass, chatLimiter: pass, evaluateLimiter: pass, insightsLimiter: pass };
});

// Every number and filing below is made up, in the shape of the SEC's company facts.
const CONTACT = 'made-up contact';
const CIK = 1234567;

const ANNUAL = { start: '2025-01-01', end: '2025-12-31', accn: '0001234567-26-000010', form: '10-K', filed: '2026-02-10' };
const LAST_YEAR_9M = { start: '2025-01-01', end: '2025-09-30', accn: '0001234567-25-000080', form: '10-Q', filed: '2025-10-30' };
const Q3 = { accn: '0001234567-26-000080', form: '10-Q', filed: '2026-10-30' };
const NINE_MONTHS = { ...Q3, start: '2026-01-01', end: '2026-09-30' };
const QUARTER = { ...Q3, start: '2026-07-01', end: '2026-09-30' };
const PRIOR_9M = { ...Q3, start: '2025-01-01', end: '2025-09-30' };

/** One measure as a company reports it: the year, this year so far, the third quarter alone and last year so far. */
const reported = ({ annual, current, quarter, prior }) => [
  { ...ANNUAL, val: annual },
  { ...NINE_MONTHS, val: current },
  { ...QUARTER, val: quarter },
  { ...PRIOR_9M, val: prior },
];
const EPS = reported({ annual: 4, current: 3.6, quarter: 1.3, prior: 2.9 });
const REVENUE = reported({ annual: 4000, current: 3600, quarter: 1300, prior: 2900 });
const NET_INCOME = reported({ annual: 400, current: 360, quarter: 130, prior: 290 });
const COVER = { ...Q3, end: '2026-10-16' };
/** The value of the shares the public holds, which only an annual report states. */
const publicFloat = (val) => ({ end: '2025-06-30', accn: ANNUAL.accn, form: ANNUAL.form, filed: ANNUAL.filed, val });

const companyFacts = ({
  eps = EPS, revenue = { Revenues: REVENUE }, netIncome = NET_INCOME, shares = [{ ...COVER, val: 100 }],
  floats = [publicFloat(8000)], gaap = {},
} = {}) => ({
  cik: CIK,
  entityName: 'Example Corp',
  facts: {
    dei: { EntityCommonStockSharesOutstanding: { units: { shares } }, EntityPublicFloat: { units: { USD: floats } } },
    'us-gaap': {
      EarningsPerShareDiluted: { units: { 'USD/shares': eps } },
      NetIncomeLoss: { units: { USD: netIncome } },
      ...Object.fromEntries(Object.entries({ ...revenue, ...gaap }).map(([concept, USD]) => [concept, { units: { USD } }])),
    },
  },
});

const tickers = (...entries) => Object.fromEntries(entries.map(([ticker, cik = CIK], index) => (
  [index, { cik_str: cik, ticker, title: 'Example Corp' }]
)));

const DAY = 86_400;
const chart = ({ currency = 'USD', splits } = {}) => ({
  chart: { result: [{
    meta: { currency },
    timestamp: [Date.parse('2026-11-30T14:30:00Z') / 1000, Date.parse('2026-12-01T14:30:00Z') / 1000],
    indicators: { quote: [{ open: [90, 93], high: [92, 95], low: [89, 92], close: [91, 94], volume: [1000, 3000] }] },
    ...(splits ? { events: { splits } } : {}),
  }] },
});

const json = (body) => new Response(JSON.stringify(body));

let sec;
let answers;
let fetchMock;
const callsTo = (host) => fetchMock.mock.calls.filter(([url]) => new URL(url).hostname === host);
const get = (symbol = 'EXMP', options = {}) => sec.getSecFundamentals(symbol, { price: 94, currency: 'USD', splits: [], ...options });

beforeEach(async () => {
  // Each test gets its own empty caches.
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T15:00:00.000Z'));
  vi.stubEnv('SEC_CONTACT', CONTACT);
  vi.stubEnv('MARKET_DATA_PROVIDER', 'yahoo');
  vi.stubEnv('TWELVE_DATA_API_KEY', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  answers = {
    'www.sec.gov': () => json(tickers(['EXMP'])),
    'data.sec.gov': () => json(companyFacts()),
    // Yahoo refuses its company endpoint without a login and still answers for prices.
    'query1.finance.yahoo.com': (url) => (url.pathname.startsWith('/v8/') ? json(chart()) : new Response('{}', { status: 401 })),
  };
  fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const target = new URL(url);
    if (!answers[target.hostname]) throw new Error(`Unexpected request to ${target.hostname}`);
    return answers[target.hostname](target, options);
  });
  sec = await import('../utils/secFundamentals.js');
  // Requests are spaced out, so let waiting ones through without waiting for real.
  const { getSecFundamentals } = sec;
  sec = { ...sec, getSecFundamentals: async (...args) => {
    const answer = getSecFundamentals(...args);
    await vi.advanceTimersByTimeAsync(1000);
    return answer;
  } };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('trailingTwelveMonths', () => {
  const without = (dropped) => REVENUE.filter((fact) => fact.start !== dropped.start || fact.end !== dropped.end);

  it('adds this year so far to the last full year and takes off the same months of last year', () => {
    expect(sec.trailingTwelveMonths(REVENUE)).toBe(4000 + 3600 - 2900);
  });

  it('is the annual figure right after an annual report', () => {
    const annualReport = { accn: '0001234567-27-000010', form: '10-K', filed: '2027-02-10' };
    expect(sec.trailingTwelveMonths([
      ...REVENUE,
      { ...annualReport, start: '2026-01-01', end: '2026-12-31', val: 5100 },
      { ...annualReport, start: '2026-10-01', end: '2026-12-31', val: 1500 },
      { ...annualReport, start: '2025-01-01', end: '2025-12-31', val: 4000 },
    ])).toBe(5100);
  });

  it.each([
    ['the full year', ANNUAL],
    ['this year so far', NINE_MONTHS],
    ['the same months of last year', PRIOR_9M],
  ])('is null without %s', (_label, missing) => {
    expect(sec.trailingTwelveMonths(without(missing))).toBeNull();
  });

  it('is null when nothing was reported', () => {
    expect(sec.trailingTwelveMonths([])).toBeNull();
  });

  it('uses the latest filing for a period that was restated, whatever the order', () => {
    const restated = [...REVENUE, { ...LAST_YEAR_9M, val: 3000 }];
    expect(sec.trailingTwelveMonths(restated)).toBe(4700);
    expect(sec.trailingTwelveMonths(restated.toReversed())).toBe(4700);
  });

  it('matches years of 52 and 53 weeks', () => {
    expect(sec.trailingTwelveMonths([
      { ...ANNUAL, start: '2024-12-29', end: '2026-01-03', val: 4000 },
      { ...NINE_MONTHS, start: '2026-01-04', end: '2026-10-03', val: 3600 },
      { ...PRIOR_9M, start: '2024-12-29', end: '2025-09-27', val: 2900 },
    ])).toBe(4700);
  });

  it('skips a value that is not a number', () => {
    expect(sec.trailingTwelveMonths([...without(NINE_MONTHS), { ...NINE_MONTHS, val: null }])).toBeNull();
  });

  it('leaves no rounding dust on earnings per share', () => {
    expect(sec.trailingTwelveMonths(reported({ annual: 6.11, current: 4.93, quarter: 1.6, prior: 4.75 }))).toBe(6.29);
  });
});

describe('getSecFundamentals', () => {
  it('returns every figure with the filing it comes from', async () => {
    await expect(get()).resolves.toEqual({
      marketCap: 9400,
      trailingEps: 4.7,
      trailingPE: 20,
      totalRevenue: 4700,
      netIncome: 470,
      filing: {
        form: '10-Q',
        periodEnd: '2026-09-30',
        filed: '2026-10-30',
        url: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000080/0001234567-26-000080-index.htm',
      },
      reasons: {},
    });
    expect(callsTo('data.sec.gov')[0][0].toString()).toBe('https://data.sec.gov/api/xbrl/companyfacts/CIK0001234567.json');
  });

  describe('the contact address', () => {
    it.each(['', '   '])('makes no request when it is %j, and says that reports are not switched on', async (contact) => {
      vi.stubEnv('SEC_CONTACT', contact);
      const { reasons, ...result } = await get();
      expect(result).toEqual({ marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: null, netIncome: null, filing: null });
      expect(new Set(Object.values(reasons))).toEqual(new Set(['Company reports from the SEC are not switched on for this site (SEC_CONTACT is not set).']));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('is not named as the cause for a ticker that has no such report anyway', async () => {
      vi.stubEnv('SEC_CONTACT', '');
      for (const [symbol, currency] of [['^GSPC', 'USD'], ['BTC-USD', 'USD'], ['GC=F', 'USD'], ['RY.TO', 'CAD'], ['VOD.L', 'GBp']]) {
        await expect(sec.getSecFundamentals(symbol, { price: 100, currency, splits: [] })).resolves.toBeNull();
      }
    });

    it('is only in the User-Agent, which cannot follow a redirect to another site', async () => {
      const result = await get();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mock.calls.forEach(([url, { headers: { 'User-Agent': agent, ...headers }, redirect }]) => {
        expect(url.toString()).toMatch(/^https:\/\/(www|data)\.sec\.gov\//);
        expect(agent).toBe(`PatternGrow ${CONTACT}`);
        expect(`${decodeURIComponent(url)}${JSON.stringify(headers)}`).not.toContain(CONTACT);
        expect(redirect).toBe('error');
      });
      expect(JSON.stringify(result)).not.toContain(CONTACT);
    });

    it('stays out of the log and the answer when a request fails with it in the message', async () => {
      answers['www.sec.gov'] = () => { throw new TypeError(`"PatternGrow ${CONTACT}" is an invalid header value.`); };
      expect(JSON.stringify(await get())).not.toContain(CONTACT);
      expect(console.warn).toHaveBeenCalled();
      expect(JSON.stringify(console.warn.mock.calls)).not.toContain(CONTACT);
    });
  });

  it.each([
    ['a loss', { annual: -4, current: -3.6, quarter: -1.3, prior: -2.9 }, -4.7],
    ['earnings of exactly zero', { annual: 0, current: 0, quarter: 0, prior: 0 }, 0],
  ])('shows earnings per share but no P/E after %s', async (_label, values, trailingEps) => {
    answers['data.sec.gov'] = () => json(companyFacts({ eps: reported(values) }));
    const result = await get();
    expect(result).toMatchObject({ trailingEps, trailingPE: null, marketCap: 9400 });
    expect(result.reasons).toEqual({ trailingPE: expect.any(String) });
  });

  it.each([
    ['reports several share classes', [{ ...COVER, val: 60 }, { ...COVER, val: 40 }]],
    ['gives no count for the whole company', [{ ...ANNUAL, end: '2026-01-30', val: 100 }]],
  ])('leaves market cap blank when the filing %s', async (_label, shares) => {
    answers['data.sec.gov'] = () => json(companyFacts({ shares }));
    const result = await get();
    expect(result).toMatchObject({ marketCap: null, trailingEps: 4.7, trailingPE: 20 });
    expect(result.reasons).toEqual({ marketCap: expect.any(String) });
  });

  it('accepts one share count that is listed twice', async () => {
    answers['data.sec.gov'] = () => json(companyFacts({ shares: [{ ...COVER, val: 100 }, { ...COVER, val: 100 }] }));
    await expect(get()).resolves.toMatchObject({ marketCap: 9400 });
  });

  describe('after a stock split', () => {
    const PER_SHARE = { marketCap: expect.any(String), trailingEps: expect.any(String), trailingPE: expect.any(String) };

    it.each([
      ['after the filing', '2026-11-16T14:30:00.000Z'],
      ['between the share count and the filing', '2026-10-20'],
    ])('leaves per-share and share-count figures blank for a split %s', async (_label, date) => {
      const result = await get('EXMP', { splits: [{ date, ratio: 4 }] });
      expect(result).toMatchObject({ marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: 4700, netIncome: 470 });
      expect(result.reasons).toEqual(PER_SHARE);
    });

    it.each([
      ['before the split', '2026-06-08'],
      ['the day of the split, when it may use either basis', '2026-02-10'],
    ])('leaves earnings per share blank when the annual report is from %s', async (_label, date) => {
      const result = await get('EXMP', { splits: [{ date, ratio: 4 }] });
      expect(result).toMatchObject({ marketCap: 9400, trailingEps: null, trailingPE: null });
      expect(result.reasons).toEqual({ trailingEps: expect.any(String), trailingPE: expect.any(String) });
    });

    it('shows them when every filing used is from after the split', async () => {
      await expect(get('EXMP', { splits: [{ date: '2026-02-09', ratio: 4 }] })).resolves.toMatchObject({ marketCap: 9400, trailingEps: 4.7, reasons: {} });
    });

    it('leaves them blank when the price source does not report splits', async () => {
      const result = await get('EXMP', { splits: undefined });
      expect(result).toMatchObject({ marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: 4700 });
      expect(result.reasons).toEqual(PER_SHARE);
    });

    it('leaves earnings blank when a filing is older than the year of prices the splits come from', async () => {
      vi.setSystemTime(new Date('2027-02-20T15:00:00.000Z'));
      await expect(get()).resolves.toMatchObject({ marketCap: 9400, trailingEps: null, trailingPE: null });
    });
  });

  it('leaves price-based figures blank without a price', async () => {
    const result = await get('EXMP', { price: null });
    expect(result).toMatchObject({ marketCap: null, trailingPE: null, trailingEps: 4.7 });
    expect(result.reasons).toEqual({ marketCap: expect.any(String), trailingPE: expect.any(String) });
  });

  it('does not fall back to an old figure the company stopped reporting', async () => {
    const old = [{ start: '2016-01-01', end: '2016-12-31', accn: '0001234567-17-000010', form: '10-K', filed: '2017-02-10', val: 9 }];
    answers['data.sec.gov'] = () => json(companyFacts({ eps: old, revenue: { SalesRevenueNet: old, Revenues: old } }));
    const result = await get();
    expect(result).toMatchObject({ trailingEps: null, trailingPE: null, totalRevenue: null, netIncome: 470 });
    expect(result.reasons).toEqual({ trailingEps: expect.any(String), trailingPE: expect.any(String), totalRevenue: expect.any(String) });
  });

  it('leaves every figure blank when the company has stopped filing', async () => {
    vi.setSystemTime(new Date('2027-06-01T15:00:00.000Z'));
    const result = await get();
    expect(result).toMatchObject({
      marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: null, netIncome: null, filing: { filed: '2026-10-30' },
    });
    expect(Object.keys(result.reasons)).toHaveLength(5);
  });

  describe('revenue', () => {
    const contracts = reported({ annual: 1000, current: 900, quarter: 300, prior: 700 });

    it('is the total when sales to customers are only part of it', async () => {
      answers['data.sec.gov'] = () => json(companyFacts({ revenue: { RevenueFromContractWithCustomerExcludingAssessedTax: contracts, Revenues: REVENUE } }));
      await expect(get()).resolves.toMatchObject({ totalRevenue: 4700 });
    });

    it('is sales to customers when that is the only total', async () => {
      answers['data.sec.gov'] = () => json(companyFacts({ revenue: { RevenueFromContractWithCustomerExcludingAssessedTax: contracts } }));
      await expect(get()).resolves.toMatchObject({ totalRevenue: 1200 });
    });

    it('is blank for a bank that only tags its fees', async () => {
      answers['data.sec.gov'] = () => json(companyFacts({
        revenue: { RevenueFromContractWithCustomerExcludingAssessedTax: contracts }, gaap: { NoninterestIncome: contracts },
      }));
      const result = await get();
      expect(result.totalRevenue).toBeNull();
      expect(result.reasons).toEqual({ totalRevenue: expect.any(String) });
    });
  });

  describe('net income', () => {
    const old = [{ start: '2016-01-01', end: '2016-12-31', accn: '0001234567-17-000010', form: '10-K', filed: '2017-02-10', val: 9 }];
    const afterPreferred = reported({ annual: 390, current: 350, quarter: 125, prior: 280 });
    const withMinorities = reported({ annual: 420, current: 380, quarter: 140, prior: 300 });

    it.each([
      ['the plain figure when the company gives all three', NET_INCOME, afterPreferred, 470],
      ['the figure after preferred dividends when the company stopped giving the plain one', old, afterPreferred, 460],
      ['the figure including minority interests when it gives neither', old, old, 500],
    ])('is %s', async (_label, netIncome, NetIncomeLossAvailableToCommonStockholdersBasic, expected) => {
      answers['data.sec.gov'] = () => json(companyFacts({
        netIncome, gaap: { NetIncomeLossAvailableToCommonStockholdersBasic, ProfitLoss: withMinorities },
      }));
      await expect(get()).resolves.toMatchObject({ netIncome: expected, reasons: {} });
    });

    it('is blank when none of them is current, without saying the company left it out', async () => {
      answers['data.sec.gov'] = () => json(companyFacts({ netIncome: old }));
      const result = await get();
      expect(result.netIncome).toBeNull();
      expect(result.reasons).toEqual({ netIncome: expect.stringMatching(/^We could not find/) });
    });
  });

  const PER_SHARE_BLANK = { marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: 4700, netIncome: 470 };

  describe('a ticker that may not be one ordinary share', () => {
    const notOneShare = expect.stringMatching(/one ordinary share/);
    const ALL_BLANK = { marketCap: notOneShare, trailingEps: notOneShare, trailingPE: notOneShare };

    it.each([
      ['depositary shares, priced for many ordinary shares each', [publicFloat(500)]],
      ['a subsidiary\'s note, when the public holds none of its shares', [publicFloat(0)]],
      ['a subsidiary\'s note, when the public held some shares before', [
        { ...publicFloat(8000), end: '2024-06-30', accn: '0001234567-25-000010', filed: '2025-02-10' }, publicFloat(0),
      ]],
    ])('leaves per-share figures blank for %s', async (_label, floats) => {
      answers['data.sec.gov'] = () => json(companyFacts({ floats }));
      const result = await get();
      expect(result).toMatchObject(PER_SHARE_BLANK);
      expect(result.reasons).toEqual(ALL_BLANK);
    });

    // The tickers and company numbers of ZLAB, GPCR and AMBO are real; the figures are made up.
    it.each([
      ['ZLAB', 1704292],
      ['GPCR', 1888886],
      ['AMBO', 1494558],
    ])('leaves per-share figures blank for %s, known depositary shares, though the price fits the public\'s holding', async (symbol, cik) => {
      answers['www.sec.gov'] = () => json(tickers([symbol, cik]));
      const result = await get(symbol);
      expect(result).toMatchObject(PER_SHARE_BLANK);
      expect(result.reasons).toEqual(ALL_BLANK);
    });

    it.each([
      ['the company is known to trade as depositary shares', 'AMBO', 1494558, 8000],
      ['the public holds none of its shares', 'EXMP', CIK, 0],
    ])('leaves earnings per share blank without a share count to check when %s', async (_label, symbol, cik, float) => {
      answers['www.sec.gov'] = () => json(tickers([symbol, cik]));
      answers['data.sec.gov'] = () => json(companyFacts({ shares: [], floats: [publicFloat(float)] }));
      const result = await get(symbol);
      expect(result).toMatchObject(PER_SHARE_BLANK);
      expect(result.reasons).toEqual({ ...ALL_BLANK, marketCap: expect.any(String) });
    });

    it.each([
      ['mostly held by one owner', [publicFloat(2000)]],
      ['too new for an annual report that states what the public holds', []],
    ])('shows them for a company that is %s', async (_label, floats) => {
      answers['data.sec.gov'] = () => json(companyFacts({ floats }));
      await expect(get()).resolves.toMatchObject({ marketCap: 9400, trailingEps: 4.7, trailingPE: 20, reasons: {} });
    });

    it('blames a reverse split, not the ticker, for a price that jumped with it', async () => {
      const result = await get('EXMP', { price: 1880, splits: [{ date: '2026-11-16', ratio: 0.05 }] });
      expect(result).toMatchObject(PER_SHARE_BLANK);
      Object.values(result.reasons).forEach((reason) => expect(reason).toMatch(/split/));
    });
  });

  describe('a company with several tickers', () => {
    it.each(['EXMP-PA', 'EXNT', 'BRK-B'])('leaves per-share figures blank for %s, which may not be the share they describe', async (symbol) => {
      answers['www.sec.gov'] = () => json(tickers(['EXMP'], ['EXMP-PA'], ['EXNT'], ['BRK-B', 7654321]));
      const result = await get(symbol);
      expect(result).toMatchObject(PER_SHARE_BLANK);
      expect(Object.keys(result.reasons).sort()).toEqual(['marketCap', 'trailingEps', 'trailingPE']);
    });

    it('shows them for its main ticker', async () => {
      answers['www.sec.gov'] = () => json(tickers(['EXMP'], ['EXMP-PA'], ['EXNT']));
      await expect(get()).resolves.toMatchObject({ marketCap: 9400, trailingEps: 4.7 });
    });

    // Real tickers in the order the SEC listed them. The company numbers and figures are made up.
    const oneClass = [{ ...COVER, val: 100 }];
    const severalClasses = []; // company facts leave out a count that is given per class
    it.each([
      ['MAA', ['MAAI', 'MAA', 'MAA-PI'], oneClass, ['MAA']], // MAAI is a preferred share
      ['NS', ['NS-PB', 'NS-PA', 'NS', 'NS-PC', 'NSS'], oneClass, ['NS']], // NSS is a note
      ['JPM', ['JPM', 'JPM-PC', 'JPM-PD', 'AMJB'], oneClass, ['JPM']],
      ['CMCSA', ['CMCSA', 'CCZ'], severalClasses, ['CMCSA']],
      ['KMI', ['KMI', 'EP-PC'], oneClass, ['KMI']], // the preferred share of a company it bought
      ['ELIQ', ['ELIQQ', 'ELIQ'], oneClass, ['ELIQ']],
      ['GOOGL', ['GOOGL', 'GOOG'], severalClasses, ['GOOGL']],
      ['no ticker of Athene, whose own share is not listed', ['ATH-PA', 'ATHS', 'ATH-PB'], oneClass, []],
      ['no ticker of Biglari, whose classes earn different amounts', ['BH-A', 'BH'], oneClass, []],
    ])('takes %s as the main share', async (_label, listed, shares, main) => {
      answers['www.sec.gov'] = () => json(tickers(...listed.map((ticker) => [ticker])));
      answers['data.sec.gov'] = () => json(companyFacts({ shares }));
      const shown = [];
      for (const ticker of listed) if ((await get(ticker)).trailingEps != null) shown.push(ticker);
      expect(shown).toEqual(main);
    });
  });

  describe('a ticker the filings do not cover', () => {
    const everyFigure = (reason) => ({
      marketCap: reason, trailingEps: reason, trailingPE: reason, totalRevenue: reason, netIncome: reason,
    });
    const blank = everyFigure(null);

    it.each([
      ['is not on the SEC list', () => { answers['www.sec.gov'] = () => json(tickers(['OTHER'])); }],
      ['has no reported figures, as a fund does', () => { answers['data.sec.gov'] = () => new Response('', { status: 404 }); }],
      ['files foreign reports only', () => {
        const foreign = (facts) => facts.map((fact) => ({ ...fact, form: '20-F' }));
        answers['data.sec.gov'] = () => json(companyFacts({ eps: foreign(EPS), netIncome: foreign(NET_INCOME), revenue: { Revenues: foreign(REVENUE) } }));
      }],
    ])('says why every figure is blank when it %s', async (_label, arrange) => {
      arrange();
      await expect(get()).resolves.toEqual({
        ...blank, filing: null,
        reasons: everyFigure('This ticker has no US company report (10-K or 10-Q). Funds and most foreign companies do not file them.'),
      });
    });

    it.each(['CAD', null])('says so when the price is in %s, without asking the SEC', async (currency) => {
      await expect(get('EXMP', { currency })).resolves.toEqual({
        ...blank, filing: null, reasons: everyFigure('Company reports are matched only with prices in US dollars.'),
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('when the SEC cannot be read', () => {
    it.each([
      ['refuses the ticker list', 'www.sec.gov', () => new Response('Undeclared automated tool', { status: 403 }), 403],
      ['sends a ticker list that is not one', 'www.sec.gov', () => json({}), 'Error'],
      ['fails on the company figures', 'data.sec.gov', () => new Response('', { status: 503 }), 503],
      ['sends a page instead of figures', 'data.sec.gov', () => new Response('<html></html>'), 'SyntaxError'],
    ])('says so on every figure, and asks again after a minute, if it %s', async (_label, host, answer, logged) => {
      const working = answers[host];
      answers[host] = answer;
      const failed = await get();
      expect(console.warn).toHaveBeenCalledWith('SEC filings unavailable:', logged);
      expect(failed).toMatchObject({ marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: null, netIncome: null, filing: null });
      expect(Object.keys(failed.reasons)).toHaveLength(5);
      expect(failed.filingsUnavailable).toBe(true);

      answers[host] = working;
      const requests = fetchMock.mock.calls.length;
      await expect(get()).resolves.toEqual(failed);
      expect(fetchMock).toHaveBeenCalledTimes(requests);
      vi.advanceTimersByTime(60_000);
      const recovered = await get();
      expect(recovered).toMatchObject({ marketCap: 9400 });
      expect(recovered).not.toHaveProperty('filingsUnavailable');
    });
  });

  it('keeps the ticker list for 24 hours and company figures for 12', async () => {
    const requests = () => [callsTo('www.sec.gov').length, callsTo('data.sec.gov').length];
    const at = (time) => vi.setSystemTime(new Date(time));
    await Promise.all([get(), get()]);
    expect(requests()).toEqual([1, 1]);
    at('2026-12-02T02:59:00Z');
    await get();
    expect(requests()).toEqual([1, 1]);
    at('2026-12-02T03:01:00Z');
    await get();
    expect(requests()).toEqual([1, 2]);
    at('2026-12-02T14:59:00Z');
    await get('OTHER');
    expect(requests()).toEqual([1, 2]);
    at('2026-12-02T15:01:00Z');
    await get('OTHER');
    expect(requests()).toEqual([2, 2]);
  });

  it('uses the price of the moment with cached figures', async () => {
    await get();
    await expect(get('EXMP', { price: 47 })).resolves.toMatchObject({ marketCap: 4700, trailingPE: 10 });
    expect(callsTo('data.sec.gov')).toHaveLength(1);
  });

  it('starts at most 5 requests in any second', async () => {
    const started = [];
    const symbols = Array.from({ length: 12 }, (_, index) => [`T${index}`, index + 1]);
    answers['www.sec.gov'] = () => { started.push(Date.now()); return json(tickers(...symbols)); };
    answers['data.sec.gov'] = () => { started.push(Date.now()); return json(companyFacts()); };
    const all = Promise.all(symbols.map(([symbol]) => get(symbol)));
    await vi.advanceTimersByTimeAsync(5000);
    await all;
    expect(started).toHaveLength(13);
    started.slice(5).forEach((time, index) => expect(time - started[index]).toBeGreaterThanOrEqual(1000));
  });
});

describe('GET /api/analytics/fundamentals', () => {
  async function fundamentals(symbol) {
    const app = express();
    app.use('/api/analytics', (await import('../routes/analytics.js')).default);
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T15:00:00.000Z') });
    const response = await request(app).get('/api/analytics/fundamentals').query({ symbol });
    expect(response.status).toBe(200);
    return response.body;
  }

  it('adds filed figures to the price history and says where each one comes from', async () => {
    const body = await fundamentals(' exmp ');
    expect(body.symbol).toBe('EXMP');
    expect(body.fundamentals).toMatchObject({
      currency: 'USD', financialCurrency: 'USD', marketCapCurrency: 'USD', volume: 3000, observedRangeHigh: 95, partial: true, dataSource: 'yahoo',
      marketCap: 9400, trailingEps: 4.7, trailingPE: 20, totalRevenue: 4700, netIncome: 470, forwardPE: null,
      filing: { form: '10-Q', periodEnd: '2026-09-30', filed: '2026-10-30', url: expect.stringMatching(/^https:\/\/www\.sec\.gov\//) },
      reasons: {},
    });
    expect(body.fundamentals.sources).toEqual({
      trailingEps: 'sec', totalRevenue: 'sec', netIncome: 'sec', marketCap: 'derived', trailingPE: 'derived',
      volume: 'derived', observedRangeHigh: 'derived', observedRangeLow: 'derived',
    });
  });

  it('passes on a split Yahoo reports after the filing', async () => {
    const yahoo = answers['query1.finance.yahoo.com'];
    const time = Date.parse('2026-11-16T14:30:00Z') / 1000;
    answers['query1.finance.yahoo.com'] = (url) => (url.pathname.startsWith('/v8/')
      ? json(chart({ splits: { [time]: { date: time, numerator: 4, denominator: 1, splitRatio: '4:1' } } })) : yahoo(url));
    const { fundamentals: result } = await fundamentals('EXMP');
    expect(result).toMatchObject({ marketCap: null, trailingEps: null, trailingPE: null, totalRevenue: 4700 });
    expect(result.reasons).toHaveProperty('marketCap');
    expect(result.sources).not.toHaveProperty('marketCap');
  });

  it('marks figures that are blank only because the SEC cannot be read, and no others', async () => {
    answers['www.sec.gov'] = () => json(tickers(['OTHER']));
    expect((await fundamentals('EXMP')).fundamentals).not.toHaveProperty('filingsUnavailable');
    vi.resetModules();
    answers['www.sec.gov'] = () => new Response('', { status: 503 });
    expect((await fundamentals('EXMP')).fundamentals).toMatchObject({ marketCap: null, volume: 3000, filing: null, filingsUnavailable: true });
  });

  it('gives the reason, and does not contact the SEC, without SEC_CONTACT', async () => {
    vi.stubEnv('SEC_CONTACT', '');
    const { fundamentals: result } = await fundamentals('EXMP');
    expect(result).toMatchObject({ marketCap: null, trailingEps: null, totalRevenue: null, volume: 3000, filing: null });
    expect(result.reasons.marketCap).toMatch(/not switched on/);
    expect(result.sources).not.toHaveProperty('trailingEps');
    expect(fetchMock.mock.calls.every(([url]) => !new URL(url).hostname.endsWith('sec.gov'))).toBe(true);
  });

  it.each(['CAD', undefined])('does not mix dollar filings with a price in %s', async (currency) => {
    const yahoo = answers['query1.finance.yahoo.com'];
    answers['query1.finance.yahoo.com'] = (url) => (url.pathname.startsWith('/v8/') ? json(chart({ currency: currency ?? null })) : yahoo(url));
    const { fundamentals: result } = await fundamentals('EXMP');
    expect(result).toMatchObject({
      marketCap: null, totalRevenue: null, filing: null, financialCurrency: null, reasons: { marketCap: expect.stringMatching(/US dollars/) },
    });
    expect(result.sources).not.toHaveProperty('marketCap');
    expect(callsTo('www.sec.gov')).toHaveLength(0);
  });

  it('labels every figure as Yahoo\'s when its company endpoint answers', async () => {
    answers['query1.finance.yahoo.com'] = () => json({ quoteSummary: { result: [{
      price: { currency: 'USD', marketCap: { raw: 9000 }, regularMarketTime: { raw: 20_000 * DAY } },
      financialData: { totalRevenue: { raw: 4600 } },
      incomeStatementHistoryQuarterly: { incomeStatementHistory: [{ endDate: { fmt: '2026-09-30' }, totalRevenue: { raw: 1300 } }] },
    }] } });
    const { fundamentals: result } = await fundamentals('EXMP');
    expect(result).toMatchObject({ marketCap: 9000, totalRevenue: 4600, trailingEps: null, partial: false, filing: null, reasons: {} });
    expect(result.sources).toEqual({ marketCap: 'yahoo', totalRevenue: 'yahoo', quarterlyResults: 'yahoo' });
    expect(callsTo('www.sec.gov')).toHaveLength(0);
  });
});
