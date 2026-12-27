// This site writes a share class with a hyphen (BRK-B), brokers with a dot, a slash or a space.

/** Whether `symbol` is a US stock or fund in this site's spelling. Not RY.TO, BTC-USD or ^GSPC. */
export function usStock(symbol) {
  return typeof symbol === 'string' && /^[A-Z]{1,5}(-[A-Z])?$/.test(symbol);
}

export function withDot(symbol) {
  return symbol.replace('-', '.');
}

/** A dot or a space only counts before a single last letter: RY.TO is a listing in Toronto on this site too. */
export function fromBroker(symbol) {
  return String(symbol).replace(/\/|[. ](?=[A-Z]$)/, '-');
}
