import { describe, expect, it } from 'vitest';
import { guidesFor } from '../../frontend/src/utils/brokerGuides.js';
import { brokerLinks, orderText, ownAppWords } from '../../frontend/src/utils/brokerLinks.js';

describe('links to the page of a stock at the reader\'s own broker', () => {
  it('are the addresses that were checked for AAPL, and none at two brokers', () => {
    expect(brokerLinks('AAPL', 'Apple Inc.')).toEqual([
      { broker: 'Robinhood', ticker: 'AAPL', url: 'https://robinhood.com/stocks/AAPL' },
      { broker: 'moomoo', ticker: 'AAPL', url: 'https://www.moomoo.com/stock/AAPL-US' },
      { broker: 'Charles Schwab', ticker: 'AAPL', url: 'https://www.schwab.com/research/stocks/quotes/summary/aapl' },
      { broker: 'Fidelity', ticker: 'AAPL', url: 'https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=AAPL' },
      { broker: 'E*TRADE', ticker: 'AAPL', url: 'https://www.etrade.wallst.com/etrade-web/snapshot?symbol=AAPL' },
      { broker: 'Public', ticker: 'AAPL', url: 'https://public.com/stocks/aapl' },
      { broker: 'Webull', ticker: 'AAPL', url: null },
      { broker: 'Interactive Brokers', ticker: 'AAPL', url: null },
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
      null,
      null,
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
      { broker: 'Webull', ticker: 'BRK-B', url: null },
      { broker: 'Interactive Brokers', ticker: 'BRK B', url: null },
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
    expect(brokerLinks(symbol, name)).toHaveLength(8);
  });
});

describe('the card about the own app of a broker', () => {
  const names = guidesFor({ realAccounts: true, connections: [] }).filter(({ broker }) => broker !== 'none').map(({ name }) => name);

  it.each(['Webull', 'Interactive Brokers'])('says that there is no link to a stock at %s, and offers the order as text', (name) => {
    expect(names).toContain(name);
    expect(brokerLinks('AAPL', 'Apple Inc.').find(({ broker }) => broker === name).url).toBeNull();
    expect(ownAppWords(name)).toEqual({
      gives: `This site has no link to a stock at ${name}. It gives you the order as text to copy. You place the order there, and this site sees nothing of it.`,
      cost: 'Nothing for the text. The usual fees of your broker apply.',
      who: 'Everybody.',
      button: 'Go to the order text',
    });
  });

  it('offers a link and the text at the brokers with a link, and leaves it open for another one', () => {
    for (const name of names.filter((one) => !['Webull', 'Interactive Brokers'].includes(one))) {
      expect(ownAppWords(name)).toEqual({
        gives: 'Opens a stock at your broker and copies the order as text. You place the order there, and this site sees nothing of it.',
        cost: 'Nothing for the links. The usual fees of your broker apply.',
        who: 'Everybody. If there is no link for your broker, copy the order as text.',
        button: 'Go to the links',
      });
    }
  });
});

describe('the order as text to copy', () => {
  it('names side, shares, ticker, price and how long it is good for', () => {
    expect(orderText({ side: 'buy', quantity: 10, type: 'limit', limitPrice: 580 }, 'BRKB')).toBe('Buy 10 shares of BRKB, limit $580.00, good for one trading day');
    expect(orderText({ side: 'sell', quantity: 1, type: 'limit', limitPrice: 0.1234 }, 'ABC')).toBe('Sell 1 share of ABC, limit $0.1234, good for one trading day');
    expect(orderText({ side: 'sell', quantity: 1200, type: 'market', limitPrice: null }, 'BRK/B')).toBe('Sell 1,200 shares of BRK/B at the market price, good for one trading day');
    const { ticker } = brokerLinks('BRK-B', 'Berkshire Hathaway Inc.').find(({ broker }) => broker === 'Interactive Brokers');
    expect(orderText({ side: 'buy', quantity: 1, type: 'limit', limitPrice: 580 }, ticker)).toBe('Buy 1 share of BRK B, limit $580.00, good for one trading day');
  });
});
