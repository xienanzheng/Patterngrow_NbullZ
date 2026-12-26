import { describe, expect, it } from 'vitest';
import {
  formatChange,
  formatCompact,
  formatDay,
  formatGain,
  formatLargeMoney,
  formatNumber,
  formatPrice,
  formatShare,
  formatSigned,
  priceDecimals,
} from '../../frontend/src/utils/format.js';

describe('prices', () => {
  it('are never rounded to the nearest 10', () => {
    // Both printed $1.34K before.
    expect(formatPrice(1335.01, 'USD')).toBe('$1,335.01');
    expect(formatPrice(1344.99, 'USD')).toBe('$1,344.99');
    expect(formatPrice(1349.81, 'USD')).toBe('$1,349.81');
    expect(formatPrice(98765.4321)).toBe('98,765.43');
  });

  it('keep four significant digits below 1', () => {
    expect(formatPrice(0.819, 'USD')).toBe('$0.8190');
    expect(formatPrice(0.0335)).toBe('0.03350');
    expect(formatPrice(0.0002, 'USD')).toBe('$0.0002000');
    expect(formatPrice(0.00000842)).toBe('0.000008420');
    expect([5, 1, 0.99, 0.09].map(priceDecimals)).toEqual([2, 2, 4, 5]);
  });

  it('put the minus before the currency and give zero no sign', () => {
    expect(formatPrice(-3.24, 'USD')).toBe('−$3.24');
    expect(formatPrice(-3.24)).toBe('−3.24');
    expect(formatPrice(0, 'USD')).toBe('$0.00');
    expect(formatPrice(-0, 'USD')).toBe('$0.00');
  });

  it('name every currency but the US dollar by its code, so pence are not read as pounds', () => {
    expect(formatPrice(2500, 'GBp')).toBe('GBp 2,500.00');
    expect(formatPrice(3000, 'JPY')).toBe('JPY 3,000.00');
    expect(formatPrice(3000, null)).toBe('3,000.00');
  });

  it('are blank when missing, never zero', () => {
    for (const missing of [null, undefined, NaN, Infinity, '']) {
      expect(formatPrice(missing, 'USD')).toBe('--');
      expect(formatLargeMoney(missing, 'USD')).toBe('--');
      expect(formatNumber(missing)).toBe('--');
      expect(formatCompact(missing)).toBe('--');
      expect(formatChange(missing)).toBe('--');
      expect(formatSigned(missing)).toBe('--');
      expect(formatShare(missing)).toBe('--');
    }
  });
});

describe('large amounts', () => {
  it('are shortened to three or more digits, with the sign first', () => {
    expect(formatLargeMoney(3_456_000_000_000, 'USD')).toBe('$3.46T');
    expect(formatLargeMoney(-1_981_000_000, 'USD')).toBe('−$1.98B');
    expect(formatLargeMoney(12_300_000, 'EUR')).toBe('EUR 12.30M');
    expect(formatLargeMoney(10_000, 'USD')).toBe('$10,000.00');
    expect(formatLargeMoney(999_999_999_999, 'USD')).toBe('$1.00T');
  });
});

describe('numbers and changes', () => {
  it('never print minus zero', () => {
    expect(formatChange(-0.003)).toBe('0.00%');
    expect(formatNumber(-0.003)).toBe('0');
    expect(formatNumber(-0.00001, 4)).toBe('0');
    expect(formatNumber(-0.003, 2, { fixed: true })).toBe('0.00');
    expect(formatSigned(-0.001)).toBe('0.00');
  });

  it('carry the direction as a sign, not only as a colour', () => {
    expect(formatChange(1.234)).toBe('+1.23%');
    expect(formatChange(-1.234)).toBe('−1.23%');
    expect(formatChange(1234.5)).toBe('+1,234.50%');
    expect(formatSigned(0.35)).toBe('+0.35');
    expect(formatSigned(-0.2)).toBe('−0.20');
  });

  it('write a gain in money with its sign and in cents', () => {
    expect(formatGain(1234.5, 'USD')).toBe('+$1,234.50');
    expect(formatGain(-0.4, 'USD')).toBe('−$0.40');
    expect(formatGain(0.001, 'USD')).toBe('$0.00');
    expect(formatGain(12, 'CAD')).toBe('+CAD 12.00');
    expect(formatGain(null, 'USD')).toBe('--');
  });

  it('write shares of one as whole percentages', () => {
    expect(formatShare(0.564)).toBe('56%');
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(1)).toBe('100%');
  });
});

describe('calendar dates', () => {
  it('stay on their own day in every time zone', () => {
    expect(formatDay('2026-12-28')).toBe('Dec 28, 2026');
    // The backup provider sends a day as midnight UTC, which is still the day before in New York.
    expect(formatDay('2026-12-24T00:00:00.000Z')).toBe('Dec 24, 2026');
    expect(formatDay(null)).toBe('--');
    expect(formatDay('soon')).toBe('--');
  });
});
