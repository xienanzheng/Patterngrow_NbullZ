/** The currency a coin is priced in, which its symbol names (BTC-USD, ETH-EUR). `undefined` for anything else. */
export const coinCurrency = (symbol) => String(symbol ?? '').match(/^[A-Z0-9]+-([A-Z]{3})$/)?.[1];
