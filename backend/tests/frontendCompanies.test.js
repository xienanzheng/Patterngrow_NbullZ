import { describe, expect, it } from 'vitest';
import { companyRow, filterCompanies, NO_FILTERS, SIZES } from '../../frontend/src/utils/companies.js';

const stored = (symbol, change = {}) => ({
  symbol, name: `${symbol} Inc.`, sector: 'Technology', industry_group: 'Hardware', region: 'US', market_cap_bucket: 'Mega',
  risk_bucket: 'High Volatility', style_factors: ['Growth'], ipo_year: 1980, prototype_score: 0.7, ...change,
});

describe('one company of the stored list', () => {
  it('is shown with plain words and without the made-up prototype score', () => {
    expect(companyRow(stored('AAPL'))).toEqual({
      symbol: 'AAPL', name: 'AAPL Inc.', sector: 'Technology', industry: 'Hardware', region: 'US', size: 'Mega',
      volatility: 'High', styles: ['Growth'], listed: 1980, note: null,
    });
  });

  it('leaves unknown facts empty', () => {
    expect(companyRow({ symbol: 'NEWCO', style_factors: null })).toEqual({
      symbol: 'NEWCO', name: null, sector: null, industry: null, region: null, size: null, volatility: null, styles: [], listed: null, note: null,
    });
    expect(companyRow(null)).toBeNull();
  });
});

describe('filtering the companies', () => {
  const rows = [
    companyRow(stored('NVDA', { ipo_year: 1999 })),
    companyRow(stored('AAPL')),
    companyRow(stored('SMCI', { market_cap_bucket: 'Mid', risk_bucket: 'Low Volatility', style_factors: ['Momentum'], ipo_year: 2007 })),
    companyRow(stored('ODD', { ipo_year: null, sector: 'Energy', region: 'EU' })),
  ];
  const symbols = (change) => filterCompanies(rows, { ...NO_FILTERS, ...change }).map((row) => row.symbol);

  it('hides nothing at the start and sorts by ticker', () => {
    expect(symbols({})).toEqual(['AAPL', 'NVDA', 'ODD', 'SMCI']);
  });

  it('matches a ticker or a part of the name', () => {
    expect(symbols({ text: 'nvda' })).toEqual(['NVDA']);
    expect(symbols({ text: ' aapl inc' })).toEqual(['AAPL']);
  });

  it('finds a share class written with a dot or a dash', () => {
    const berkshire = [...rows, companyRow(stored('BRK.B', { name: 'Berkshire Hathaway Inc.' }))];
    for (const text of ['BRK-B', 'brk.b', 'berkshire', 'hathaway inc.']) {
      expect(filterCompanies(berkshire, { ...NO_FILTERS, text }).map((row) => row.symbol)).toEqual(['BRK.B']);
    }
  });

  it('applies each choice', () => {
    expect(symbols({ sector: 'Energy' })).toEqual(['ODD']);
    expect(symbols({ region: 'US', style: 'Growth' })).toEqual(['AAPL', 'NVDA']);
    expect(symbols({ volatility: 'Low' })).toEqual(['SMCI']);
    expect(symbols({ size: SIZES[1].value })).toEqual(['SMCI']);
  });

  it('leaves out a company with an unknown year once a year is chosen', () => {
    expect(symbols({ since: '1990' })).toEqual(['NVDA', 'SMCI']);
  });
});
