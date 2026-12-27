import { describe, expect, it } from 'vitest';
import { afterAnswer, afterFailure, companyView } from '../../frontend/src/utils/companyFigures.js';

// The usual answer: prices from Yahoo, accounts from the company's report.
const filed = (change = {}) => ({
  currency: 'USD', financialCurrency: 'USD', marketCapCurrency: 'USD',
  marketCap: 3.81e12, trailingPE: 34.483, trailingEps: 7.46, totalRevenue: 4.16e11, netIncome: 1.12e11,
  fiftyTwoWeekLow: 0.673, fiftyTwoWeekHigh: 5.31, volume: 4.1e7, averageVolume: 4.6e7, averageVolumeWindow: '30 sessions',
  forwardPE: null, beta: null, partial: true,
  sources: { marketCap: 'derived', trailingPE: 'derived', trailingEps: 'sec', totalRevenue: 'sec', netIncome: 'sec', fiftyTwoWeekLow: 'derived', fiftyTwoWeekHigh: 'derived', volume: 'derived', averageVolume: 'derived' },
  filing: { form: '10-K', periodEnd: '2026-09-26', filed: '2026-10-30', url: 'https://www.sec.gov/x' },
  reasons: {},
  ...change,
});
const figure = (view, label) => [...view.figures, ...view.more].find((item) => item.label === label);

describe('company figures', () => {
  it('are written out with their currency and exact 52-week range', () => {
    const view = companyView(filed());
    expect(view.figures.map(({ label, value }) => [label, value])).toEqual([
      ['Market cap', '$3.81T'], ['P/E, last 12 months', '34.48'], ['Earnings per share, last 12 months', '$7.46'],
      ['Revenue, last 12 months', '$416.00B'], ['Net income, last 12 months', '$112.00B'], ['52-week range', '$0.6730 to $5.31'],
    ]);
    expect(figure(view, 'Average volume, 30 sessions').value).toBe('46M');
  });

  it('say where they come from', () => {
    expect(companyView(filed()).origin).toEqual([
      { text: 'Earnings per share, revenue and net income are from the 10-K for the period to Sep 26, 2026, filed Oct 30, 2026.', url: 'https://www.sec.gov/x' },
      { text: 'Market cap and P/E are worked out from that report and the current price.' },
      { text: '52-week range, volume and average volume are worked out from the price history.' },
    ]);
    expect(companyView(filed({ filing: null, sources: { marketCap: 'yahoo', trailingPE: 'yahoo' } })).origin).toEqual([
      { text: 'Market cap and P/E are from Yahoo Finance.' },
    ]);
    expect(companyView(filed({ filing: { form: '10-Q', periodEnd: '2026-09-26', filed: '2026-10-30', url: 'javascript:alert(1)' } })).origin[0].url).toBeNull();
  });

  it('gives the reason beside a figure that is blank', () => {
    const view = companyView(filed({ trailingEps: null, trailingPE: null, reasons: { trailingEps: 'The stock has split since these figures were filed.', trailingPE: 'Earnings per share are not above zero.' } }));
    expect(figure(view, 'Earnings per share, last 12 months')).toMatchObject({ value: '--', note: 'The stock has split since these figures were filed.' });
    expect(figure(view, 'P/E, last 12 months').note).toBe('Earnings per share are not above zero.');
    expect(view.reason).toBeNull();
  });

  it('says one shared reason once instead of under every figure', () => {
    const reason = 'This ticker has no US company report (10-K or 10-Q).';
    const none = { marketCap: null, trailingPE: null, trailingEps: null, totalRevenue: null, netIncome: null };
    const view = companyView(filed({ ...none, filing: null, reasons: Object.fromEntries(Object.keys(none).map((key) => [key, reason])) }));
    expect(view.reason).toBe(reason);
    expect(view.figures.map((item) => item.label)).toEqual(['52-week range']);
    expect(view.empty).toBe(false);
  });

  it('never leaves a figure blank without a reason, even when the server gives none', () => {
    const none = { marketCap: null, trailingPE: null, trailingEps: null, totalRevenue: null, netIncome: null };
    const chartOnly = companyView(filed({ ...none, filing: null, fiftyTwoWeekLow: null, fiftyTwoWeekHigh: null }));
    expect(chartOnly.reason).toBe('The data source did not give these figures.');
    expect(chartOnly.figures).toEqual([{ key: 'range', label: '52-week range', value: '--', note: 'Needs a year of daily prices.' }]);

    const some = companyView(filed({ netIncome: undefined, trailingPE: null, reasons: { trailingPE: 'Earnings per share are not above zero.' } }));
    expect(some.reason).toBeNull();
    expect(some.figures.filter((item) => item.value === '--').map((item) => [item.label, item.note])).toEqual([
      ['P/E, last 12 months', 'Earnings per share are not above zero.'],
      ['Net income, last 12 months', 'The data source did not give this figure.'],
    ]);
    expect(some.figures.filter((item) => item.value !== '--' && item.note)).toEqual([]);
  });

  it('lists what is missing in one line instead of a wall of dashes', () => {
    const view = companyView(filed({ beta: 1.09 }));
    expect(view.more.map((item) => item.label)).toEqual(['Volume, latest session', 'Average volume, 30 sessions', 'Beta']);
    expect(view.missing).toContain('forward P/E');
    expect(view.missing).not.toContain('beta');
  });

  it('keeps accounts in the currency the company reports in', () => {
    const adr = companyView(filed({ financialCurrency: 'TWD', totalRevenue: 2.894e12, totalDebt: 9.8e11 }));
    expect(figure(adr, 'Revenue, last 12 months').value).toBe('TWD 2.89T');
    expect(figure(adr, 'Total debt').value).toBe('TWD 980.00B');
    // Whether these are per receipt in dollars or per share at home is not stated.
    expect(figure(adr, 'Earnings per share, last 12 months').value).toBe('7.46');
    const london = companyView(filed({ currency: 'GBp', marketCapCurrency: 'GBP', financialCurrency: 'USD', marketCap: 1.7e11 }));
    expect(figure(london, 'Market cap').value).toBe('GBP 170.00B');
    expect(figure(london, '52-week range').value).toBe('GBp 0.6730 to GBp 5.31');
  });

  it('is only empty when nothing at all was found', () => {
    expect(companyView(null).empty).toBe(true);
    expect(companyView({ currency: 'USD', reasons: {}, sources: {} }).empty).toBe(true);
    expect(companyView({ currency: 'USD', volume: 5, reasons: {}, sources: {} }).empty).toBe(false);
  });
});

describe('company figures that could not be loaded again', () => {
  const failed = { symbol: 'AAPL', request: 'AAPL 1 0' };

  it('stay as they were, marked as not refreshed', () => {
    const before = { symbol: 'AAPL', request: 'AAPL 0 0', data: filed() };
    expect(afterFailure(before, failed)).toEqual({ ...failed, data: before.data, error: true });
    // And once more, when trying again fails too.
    expect(afterFailure(afterFailure(before, failed), { ...failed, request: 'AAPL 1 1' })).toMatchObject({ request: 'AAPL 1 1', data: before.data });
  });

  it('are not taken from another stock, or from an answer without figures', () => {
    for (const before of [null, { symbol: 'MSFT', data: filed() }, { symbol: 'AAPL', data: null }, { symbol: 'AAPL', data: { currency: 'USD', reasons: {} } }]) {
      expect(afterFailure(before, failed)).toEqual({ ...failed, data: null, error: true });
    }
  });
});

describe('company figures loaded while Yahoo refuses its company endpoint', () => {
  const now = { symbol: 'TSM', request: 'TSM 1 0' };
  const accounts = { marketCap: 1, trailingPE: 1, trailingEps: 1, totalRevenue: 1, netIncome: 1 };
  const all = (value) => Object.fromEntries(Object.keys(accounts).map((key) => [key, value]));
  const yahoo = { symbol: 'TSM', request: 'TSM 0 0', data: filed({ filing: null, partial: false, sources: all('yahoo') }) };
  const chartOnly = filed({ ...all(null), filing: null, sources: { volume: 'derived' } });

  it('do not replace the ones Yahoo gave before', () => {
    expect(afterAnswer(yahoo, now, chartOnly)).toEqual({ ...now, data: yahoo.data, error: true });
  });

  it('are shown when they have accounts from a report, when Yahoo itself has none, or when there is nothing to keep', () => {
    const fromReport = filed();
    const yahooHasNone = filed({ ...all(null), filing: null, partial: false, sources: { volume: 'yahoo' } });
    for (const data of [fromReport, yahooHasNone]) expect(afterAnswer(yahoo, now, data)).toEqual({ ...now, data });
    for (const previous of [null, { ...yahoo, symbol: 'MSFT' }, { symbol: 'TSM', data: filed() }]) {
      expect(afterAnswer(previous, now, chartOnly)).toEqual({ ...now, data: chartOnly });
    }
  });
});

describe('company figures loaded while the SEC cannot be read', () => {
  const now = { symbol: 'AAPL', request: 'AAPL 1 0' };
  const reason = 'SEC filings are unavailable right now.';
  const none = { marketCap: null, trailingPE: null, trailingEps: null, totalRevenue: null, netIncome: null };
  const blank = filed({ ...none, filing: null, filingsUnavailable: true, reasons: Object.fromEntries(Object.keys(none).map((key) => [key, reason])) });
  const before = { symbol: 'AAPL', request: 'AAPL 0 0', data: filed() };

  it('do not replace the ones the stock already had', () => {
    const kept = afterAnswer(before, now, blank);
    expect(kept).toEqual({ ...now, data: before.data, error: true });
    expect(afterAnswer(kept, { ...now, request: 'AAPL 1 1' }, blank)).toEqual({ ...now, request: 'AAPL 1 1', data: before.data, error: true });
    expect(afterAnswer(kept, { ...now, request: 'AAPL 1 2' }, filed({ marketCap: 4e12 }))).toEqual({ ...now, request: 'AAPL 1 2', data: filed({ marketCap: 4e12 }) });
  });

  it('are shown with the reason when there is nothing of this stock to keep', () => {
    for (const previous of [null, { symbol: 'MSFT', data: filed() }, { symbol: 'AAPL', data: null }, { symbol: 'AAPL', data: blank }]) {
      expect(afterAnswer(previous, now, blank)).toEqual({ ...now, data: blank });
    }
    expect(companyView(blank).reason).toBe(reason);
  });

  it('are blank for good when the cause is not a passing one, such as a split', () => {
    const split = filed({ ...none, reasons: { marketCap: 'The stock has split since these figures were filed.' } });
    expect(afterAnswer(before, now, split)).toEqual({ ...now, data: split });
    expect(afterAnswer(before, now, null)).toEqual({ ...now, data: null });
  });
});
