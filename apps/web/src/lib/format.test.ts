import { describe, expect, it } from 'vitest';
import { formatCountdown, formatMoney, formatPercentBp } from './format';

describe('formatting', () => {
  it('formats minor units in the order currency', () => {
    expect(formatMoney(41880, 'GBP')).toBe('£418.80');
    expect(formatMoney(37883, 'EUR')).toBe('€378.83');
    expect(formatMoney(0, 'GBP')).toBe('£0.00');
  });

  it.each([
    [2000, '20%'],
    [1250, '12.5%'],
    [3333, '33.33%'],
    [10000, '100%'],
  ])('formats %i bp as %s', (bp, expected) => {
    expect(formatPercentBp(bp)).toBe(expected);
  });

  it('formats the payment countdown and never shows negative time', () => {
    expect(formatCountdown(10 * 60_000)).toBe('10:00');
    expect(formatCountdown(65_400)).toBe('1:06');
    expect(formatCountdown(999)).toBe('0:01');
    expect(formatCountdown(-5_000)).toBe('0:00');
  });
});
