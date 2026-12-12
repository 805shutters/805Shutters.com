// Preserve the decimal supplied by the quote controls, including fractional tax rates.
function decimalRatio(value: number): [bigint, bigint] {
  const [digits, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = digits.split(".");
  const scale = fraction.length - Number(exponent);
  const numerator = BigInt(whole + fraction);
  return scale < 0
    ? [numerator * 10n ** BigInt(-scale), 1n]
    : [numerator, 10n ** BigInt(scale)];
}

/**
 * Match PostgreSQL numeric rounding in quote_customer_adjusted_total and
 * native_quote_money. Start with a cent-denominated base, combine the flat
 * and percentage parts, then round once, with half cents away from zero.
 */
export function quoteAdjustment(base: number, percent: number, flat = 0): number {
  if (![base, percent, flat].every(Number.isFinite)) return NaN;
  const cents = BigInt(Math.round(base * 100));
  const [rate, rateScale] = decimalRatio(percent);
  const [amount, amountScale] = decimalRatio(flat);
  const denominator = 100n * rateScale * amountScale;
  const numerator = cents * rate * amountScale + amount * 10000n * rateScale;
  const half = denominator / 2n;
  const rounded = (numerator + (numerator < 0n ? -half : half)) / denominator;
  return Number(rounded) / 100;
}
