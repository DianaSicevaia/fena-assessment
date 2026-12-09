import type { Country } from './types';

/**
 * Standard VAT rates in basis points. Per the brief, every product is charged at the
 * standard rate of the delivery country. The applied rate is snapshotted onto each
 * order, so changing a value here never alters historic orders.
 */
export const STANDARD_VAT_RATES_BP: Readonly<Record<Country, number>> = {
  GB: 2000, // 20%
  IE: 2300, // 23%
};

export function vatRateFor(country: Country): number {
  return STANDARD_VAT_RATES_BP[country];
}
