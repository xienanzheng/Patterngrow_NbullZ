import { describe, expect, it } from 'vitest';
import { brokerLinks, orderText } from '../../frontend/src/utils/brokerLinks.js';

describe('links to the page of a stock at the reader\'s own broker', () => {
  it('are the addresses that were checked for AAPL', () => {
    expect(brokerLinks('AAPL', 'Apple Inc.')).toEqual([
      { broker: 'Robinhood', ticker: 'AAPL', url: 'https://robinhood.com/stocks/AAPL' },
      { broker: 'moomoo', ticker: 'AAPL', url: 'https://www.moomoo.com/stock/AAPL-US' },
      { broker: 'Charles Schwab', ticker: 'AAPL', url: 'https://www.schwab.com/research/stocks/quotes/summary/aapl' },
      { broker: 'Fidelity', ticker: 'AAPL', url: 'https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=AAPL' },
      { broker: 'E*TRADE', ticker: 'AAPL', url: 'https://www.etrade.wallst.com/etrade-web/snapshot?symbol=AAPL' },
      { broker: 'Public', ticker: 'AAPL', url: 'https://public.com/stocks/aapl' },
    ]);
  });

  it('take a fund the same way', () => {
    expect(brokerLinks('SPY', 'SPDR S&P 500 ETF Trust').map(({ url }) => url)).toEqual([
      'https://robinhood.com/stocks/SPY',
      'https://www.moomoo.com/stock/SPY-US',
      'https://www.schwab.com/research/stocks/quotes/summary/spy',
      'https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=SPY',
      'https://www.etrade.wallst.com/etrade-web/snapshot?symbol=SPY',
      'https://public.com/stocks/spy',
    ]);
  });

  it('write a share class as each broker does', () => {
    expect(brokerLinks('BRK-B', 'Berkshire Hathaway Inc.')).toEqual([
      { broker: 'Robinhood', ticker: 'BRK.B', url: 'https://robinhood.com/stocks/BRK.B' },
      { broker: 'moomoo', ticker: 'BRK.B', url: 'https://www.moomoo.com/stock/BRK.B-US' },
      { broker: 'Charles Schwab', ticker: 'BRK/B', url: 'https://www.schwab.com/research/stocks/quotes/summary/brk.b' },
      { broker: 'Fidelity', ticker: 'BRKB', url: 'https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=BRKB' },
      { broker: 'E*TRADE', ticker: 'BRK.B', url: 'https://www.etrade.wallst.com/etrade-web/snapshot?symbol=BRK.B' },
      { broker: 'Public', ticker: 'BRK.B', url: 'https://public.com/stocks/brk.b' },
    ]);
  });

  it.each([
    'RY.TO', 'BTC-USD', '^GSPC', 'ES=F', '7203.T', 'BRK.B', 'aapl', 'ABCDEF', 'AAC-U', 'AAC-W', 'AAPL/../x', '', null, undefined,
  ])('are not there for %s', (symbol) => {
    expect(brokerLinks(symbol, 'Some Company')).toEqual([]);
  });

  it.each([
    ['AACIW', 'Armada Acquisition Corp. II Warrant'],
    ['NE-A', 'Noble Corporation plc Tranche 2 Warrants'],
    ['AACPR', 'Ares Acquisition Corporation Rights'],
    ['AACIU', 'Armada Acquisition Corp. II Units'],
  ])('are not there for %s, which is no share: %s', (symbol, name) => {
    expect(brokerLinks(symbol, name)).toEqual([]);
  });

  it.each([
    ['ET', 'Energy Transfer LP Common Units'],
    ['PAA', 'Plains All American Pipeline, L.P. Common Units'],
    ['UNFR', 'Uniform Rightsizing Inc.'],
    ['AAPL', null],
  ])('stay for %s, called %s', (symbol, name) => {
    expect(brokerLinks(symbol, name)).toHaveLength(6);
  });
});

describe('the order as text to copy', () => {
  it('names side, shares, ticker, price and how long it is good for', () => {
    expect(orderText({ side: 'buy', quantity: 10, type: 'limit', limitPrice: 580 }, 'BRKB')).toBe('Buy 10 shares of BRKB, limit $580.00, good for today only');
    expect(orderText({ side: 'sell', quantity: 1, type: 'limit', limitPrice: 0.1234 }, 'ABC')).toBe('Sell 1 share of ABC, limit $0.1234, good for today only');
    expect(orderText({ side: 'sell', quantity: 1200, type: 'market', limitPrice: null }, 'BRK/B')).toBe('Sell 1,200 shares of BRK/B at the market price, good for today only');
  });
});
