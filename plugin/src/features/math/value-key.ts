/**
 * A text key for a value, equal for equal values, for caches and distinct-value checks (UNIQUE,
 * COUNTUNIQUE, a widget's "did anything change"). It is `JSON.stringify` that doesn't throw on the
 * bigints of an exact value: a bigint is written as its digits and an `n` (`"3n"`). `undefined` is `''`,
 * which no defined value's key can be.
 * @param value - any JSON-like value, rich values and matrices of them included
 * @example valueKey(exact(1n, 3n)) // '{"kind":"exact","num":"1n","den":"3n"}'
 */
export function valueKey(value: unknown): string {
	return JSON.stringify(value, (_key, part: unknown) => (typeof part === 'bigint' ? `${part}n` : part)) ?? ''
}
