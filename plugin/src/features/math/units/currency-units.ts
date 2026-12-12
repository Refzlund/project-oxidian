/*
	──────────────────────────────
	      Currencies as units
	──────────────────────────────
	The currencies note maths reads: the euro and every currency the European Central Bank publishes a
	daily reference rate for, by ISO code (`USD`), plus the symbols cells already read
	(`sheets/engine/literal.ts`): `€ £ ¥ ₹ ₩`, and `kr` for Danish kroner. How much one is worth comes
	from the day's rates (`currency.ts`), so its `factor` is 0 here.

	→ NOTE: the codes are a fixed list so reading never waits on the rates: `250 USD in DKK` is maths
	  before any rate has arrived, and says "no rates yet" until one has.
	→ NOTE: `$` is read only before a number (`$5`, `note-syntax/units.ts`): after one it would meet a
	  `$variable` (`5$x`).
*/

import { baseDimension } from './dimension'
import type { UnitDef } from './table'

/**
 * The ECB's reference-rate currencies (its daily list as of 2026), and the euro they are quoted against.
 * BGN is kept for rates cached before Bulgaria joined the euro.
 */
export const currencyCodes = [
	'EUR',
	'USD',
	'JPY',
	'BGN',
	'CZK',
	'DKK',
	'GBP',
	'HUF',
	'PLN',
	'RON',
	'SEK',
	'CHF',
	'ISK',
	'NOK',
	'TRY',
	'AUD',
	'BRL',
	'CAD',
	'CNY',
	'HKD',
	'IDR',
	'ILS',
	'INR',
	'KRW',
	'MXN',
	'MYR',
	'NZD',
	'PHP',
	'SGD',
	'THB',
	'ZAR'
] as const

/** Symbols read after a number as well as before it (`5 €`, `€5`), and the code each means. */
const symbols: Record<string, string[]> = { EUR: ['€'], GBP: ['£'], JPY: ['¥'], INR: ['₹'], KRW: ['₩'] }

/** `kr` and `kr.`, read as Danish kroner as cells read them, with a note saying so (`names.ts`). */
export const kroner = { names: ['kr', 'kr.'], code: 'DKK', note: 'kr is read as Danish kroner (DKK); write SEK or NOK for Swedish or Norwegian kroner' }

const money = baseDimension('money')

/** Each currency as a unit, its code as its symbol. */
export const currencyUnits: readonly UnitDef[] = currencyCodes.map((code) => ({
	symbol: code,
	name: code,
	dimension: money,
	factor: 0,
	currency: true,
	aliases: symbols[code]
}))

/** Symbols read only before a number, longest first (`R$` before `$`), and the code each means. */
export const symbolsBefore: readonly [string, string][] = [
	['R$', 'BRL'],
	['$', 'USD'],
	['€', 'EUR'],
	['£', 'GBP'],
	['¥', 'JPY'],
	['₹', 'INR'],
	['₩', 'KRW']
]

/** Whether a unit's symbol is a currency code. */
export const isCurrencyCode = (symbol: string): boolean => (currencyCodes as readonly string[]).includes(symbol)

/** How many decimals a currency's amounts are shown with: 2 for most, 0 for yen, won and the like. */
export function currencyDecimals(code: string): number {
	try {
		return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
	} catch (error) {
		// `Intl` without data for this currency (an old WebView) refuses it; two decimals is right for almost all.
		if (error instanceof RangeError) return 2
		throw error
	}
}
