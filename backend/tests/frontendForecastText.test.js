import { describe, expect, it } from 'vitest';
import { predictFuturePrices } from '../utils/predictions.js';
import { forecastView } from '../../frontend/src/utils/forecastText.js';

const days = Array.from({ length: 200 }, (_, i) => {
  const close = 100 + 3 * Math.sin(i / 5);
  return { date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), open: close, high: close + 1, low: close - 1, close };
});

describe('the forecast in words', () => {
  const forecast = [...Array(59).fill({ date: '2027-03-23', value: 101.5, lower: 95, upper: 107 }), { date: '2027-03-24', value: 101.5, lower: 90, upper: 112 }];

  it('leads with the 80% range of the last day', () => {
    expect(forecastView(forecast, { currency: 'USD', pricesTo: '2026-12-24' })).toEqual({
      when: 'In 60 trading days:',
      range: '$90.00 to $112.00',
      basis: 'Worked out from daily prices up to Dec 24, 2026. The last of the 60 days is Mar 24, 2027.',
    });
  });

  it('gives the last date as an estimate for an exchange whose holidays are not known', () => {
    const basis = (holidaysKnown) => forecastView(forecast, { inputs: { holidaysKnown }, pricesTo: '2026-12-24' }).basis;
    expect(basis(true)).toMatch(/ is Mar 24, 2027\.$/);
    expect(basis(false)).toMatch(/ is about Mar 24, 2027, because holidays of this exchange are not counted\.$/);
  });

  it('writes pence as pence', () => {
    expect(forecastView(forecast, { currency: 'GBp' }).range).toBe('GBp 90.00 to GBp 112.00');
  });

  it('never gives the middle of the range, which is only the last price', () => {
    const real = predictFuturePrices(days);
    const said = JSON.stringify(forecastView(real, { currency: 'USD', pricesTo: '2026-07-19' }));
    expect(real.at(-1).value).toBe(days.at(-1).close);
    expect(said).not.toContain(days.at(-1).close.toFixed(2));
    expect(said).not.toMatch(/0\.00%|target/);
  });

  it('counts the days a forecast needs, not those of the score', () => {
    const inputs = { validCloseCount: 60, requiredCloseCount: 126 };
    expect(forecastView([], { inputs })).toEqual({ missing: 'Not enough history for a forecast. It needs 126 daily prices and this stock has 60.' });
    expect(forecastView(undefined)).toEqual({ missing: 'Not enough history for a forecast.' });
  });
});
