import { formatNumber, formatPrice } from './format.js';
import { sideWords } from './trading.js';

// The address of a stock's page at each broker, as it was on 26 December 2026. No broker promises to keep it. The last two
// have no `url`, because this site has no link for them. `lower` is the ticker in small letters, and `plain` the one without
// a mark in it. `written` is the mark that a broker puts before a share class, where that is not the point of BRK.B.
const BROKERS = [
  { broker: 'Robinhood', url: ({ ticker }) => `https://robinhood.com/stocks/${ticker}` },
  { broker: 'moomoo', url: ({ ticker }) => `https://www.moomoo.com/stock/${ticker}-US` },
  { broker: 'Charles Schwab', written: '/', url: ({ lower }) => `https://www.schwab.com/research/stocks/quotes/summary/${lower}` },
  { broker: 'Fidelity', written: '', url: ({ plain }) => `https://digital.fidelity.com/prgw/digital/research/quote/dashboard/summary?symbol=${plain}` },
  { broker: 'E*TRADE', url: ({ ticker }) => `https://www.etrade.wallst.com/etrade-web/snapshot?symbol=${ticker}` },
  { broker: 'Public', url: ({ lower }) => `https://public.com/stocks/${lower}` },
  { broker: 'Webull', written: '-' },
  { broker: 'Interactive Brokers', written: ' ' },
];

/** Many of these look like the ticker of a share, so only the name tells. A partnership such as ET has units that are shares. */
const isWarrantRightOrUnit = (symbol, name) => /\bwarrants?\b/i.test(name)
  || (symbol.endsWith('R') && /\brights?\b/i.test(name))
  || (symbol.endsWith('U') && /\bunits?\b/i.test(name));

/**
 * The pages of a US stock or fund at other brokers, each with the ticker as that broker writes it. `url` is null at a broker
 * without a link. `symbol` is in this site's spelling. Empty for everything else, and for warrants, rights and units, as far
 * as the company `name` tells.
 */
export function brokerLinks(symbol, name) {
  if (!/^[A-Z]{1,5}(-[AB])?$/.test(symbol) || isWarrantRightOrUnit(symbol, name)) return [];
  const ticker = symbol.replace('-', '.');
  const ways = { ticker, lower: ticker.toLowerCase(), plain: symbol.replace('-', '') };
  return BROKERS.map(({ broker, written = '.', url }) => ({ broker, ticker: symbol.replace('-', written), url: url ? url(ways) : null }));
}

/** What the reader gets from this site for the own app of a broker, by the `name` of that broker. */
export function ownAppWords(name) {
  if (BROKERS.some(({ broker, url }) => broker === name && !url)) {
    return {
      gives: `This site has no link to a stock at ${name}. It gives you the order as text to copy. You place the order there, and this site sees nothing of it.`,
      cost: 'Nothing for the text. The usual fees of your broker apply.',
      who: 'Everybody.',
      button: 'Go to the order text',
    };
  }
  return {
    gives: 'Opens a stock at your broker and copies the order as text. You place the order there, and this site sees nothing of it.',
    cost: 'Nothing for the links. The usual fees of your broker apply.',
    who: 'Everybody. If there is no link for your broker, copy the order as text.',
    button: 'Go to the links',
  };
}

/** The order in words, for the reader to copy into another app. `ticker` is as that app writes it. */
export function orderText({ side, quantity, type, limitPrice }, ticker) {
  const price = type === 'limit' ? `, limit ${formatPrice(limitPrice, 'USD')}` : ' at the market price';
  return `${sideWords(side)} ${formatNumber(quantity)} ${quantity === 1 ? 'share' : 'shares'} of ${ticker}${price}, good for one trading day`;
}
