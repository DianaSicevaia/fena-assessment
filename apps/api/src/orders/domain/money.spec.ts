import { describe, expect, it } from 'vitest';
import { applyBasisPoints, divideRoundHalfUp, percentToBasisPoints } from './money';

describe('divideRoundHalfUp', () => {
  it.each([
    [10, 4, 3], // 2.5 → 3 (half rounds up)
    [9, 4, 2], // 2.25 → 2
    [11, 4, 3], // 2.75 → 3
    [0, 7, 0],
    [7, 7, 1],
  ])('%i / %i = %i', (n, d, expected) => {
    expect(divideRoundHalfUp(n, d)).toBe(expected);
  });

  it('rejects negative and non-integer input', () => {
    expect(() => divideRoundHalfUp(-1, 2)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1.5, 2)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1, 0)).toThrow(RangeError);
  });
});

describe('applyBasisPoints', () => {
  it('computes 20% VAT on £249.99 as £50.00 (4999.8p rounds up)', () => {
    expect(applyBasisPoints(24999, 2000)).toBe(5000);
  });

  it('rounds exactly half a penny up', () => {
    // 12.5% of 4p = 0.5p → 1p
    expect(applyBasisPoints(4, 1250)).toBe(1);
  });

  it('refuses amounts that would overflow safe integer maths', () => {
    expect(() => applyBasisPoints(Number.MAX_SAFE_INTEGER, 2000)).toThrow(RangeError);
  });
});

describe('percentToBasisPoints', () => {
  it.each([
    ['10', 1000],
    ['12.5', 1250],
    ['12.50', 1250],
    ['0.01', 1],
    ['100', 10000],
    ['100.00', 10000],
  ])('"%s" → %i bp', (input, expected) => {
    expect(percentToBasisPoints(input)).toBe(expected);
  });

  it('accepts numbers without floating point drift', () => {
    expect(percentToBasisPoints(12.5)).toBe(1250);
    expect(percentToBasisPoints(33.33)).toBe(3333);
  });

  it.each(['12.345', '-5', 'abc', '', '1e2'])('rejects "%s"', (input) => {
    expect(() => percentToBasisPoints(input)).toThrow(RangeError);
  });
});
