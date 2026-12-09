/**
 * Integer money helpers. All amounts are minor units (pence/cents); all rates are
 * basis points (1 bp = 0.01%, 100% = 10 000 bp). No floating point is used for money.
 */

export const BP_PER_WHOLE = 10_000;

function assertNonNegativeSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${value}`);
  }
}

/** Rounds numerator / denominator to the nearest integer, halves rounded up. */
export function divideRoundHalfUp(numerator: number, denominator: number): number {
  assertNonNegativeSafeInteger(numerator, 'numerator');
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`denominator must be a positive safe integer, got ${denominator}`);
  }
  // floor(n/d + 1/2) == floor((2n + d) / 2d), computed in integers.
  const doubled = numerator * 2 + denominator;
  if (!Number.isSafeInteger(doubled)) throw new RangeError('amount too large for safe integer maths');
  return Math.floor(doubled / (denominator * 2));
}

/** Applies a basis-point rate to an amount: roundHalfUp(amount × bp / 10 000). */
export function applyBasisPoints(amountMinor: number, rateBp: number): number {
  assertNonNegativeSafeInteger(amountMinor, 'amountMinor');
  assertNonNegativeSafeInteger(rateBp, 'rateBp');
  const product = amountMinor * rateBp;
  if (!Number.isSafeInteger(product)) throw new RangeError('amount too large for safe integer maths');
  return divideRoundHalfUp(product, BP_PER_WHOLE);
}

/**
 * Converts a percentage with at most two decimals ("12.5", "20", 12.5) to basis points.
 * Parsed as a string so that 12.5 becomes exactly 1250, not 1249.9999.
 */
export function percentToBasisPoints(percent: string | number): number {
  const text = typeof percent === 'number' ? String(percent) : percent.trim();
  const match = /^(\d{1,3})(?:\.(\d{1,2})0*)?$/.exec(text);
  if (!match) throw new RangeError(`invalid percentage "${text}" (max two decimal places)`);
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  return whole * 100 + fraction;
}
