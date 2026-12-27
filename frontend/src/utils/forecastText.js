// The forecast in words. Its middle is only the last price, so nothing here names it.
import { notEnoughHistory } from './analysisText.js';
import { formatDay, formatPrice } from './format.js';

/** Where the 80% range ends, or `missing`: why there is no forecast. `inputs` are the `forecastInputs` of /insights. */
export function forecastView(forecast, { inputs, currency, pricesTo } = {}) {
  if (!forecast?.length) return { missing: notEnoughHistory('a forecast', inputs) };
  const { date, lower, upper } = forecast.at(-1);
  return {
    when: `In ${forecast.length} trading days:`,
    range: `${formatPrice(lower, currency)} to ${formatPrice(upper, currency)}`,
    basis: `Worked out from one year of daily prices up to ${formatDay(pricesTo)}. The last of the ${forecast.length} days is ${formatDay(date)}.`,
  };
}
