/*
	──────────────────────────────
	      Currency rates
	──────────────────────────────
	The day's exchange rates, as note maths reads them, and the rules for when they are fetched again.
	The rates are the European Central Bank's euro reference rates (adopted under the Math goal,
	reversible): free, no key, published on TARGET working days around 16:00 CET.

	This module is pure state: it holds the rates it was given and, when a conversion needs rates it
	lacks or that are due a refresh, calls the `needed` hook. The plugin side (`currency-service.ts`)
	sets that hook, fetches, caches the rates on the device and hands them back here.

	→ KEY: nothing is fetched until a note converts a currency, and never when the setting is off.
	→ KEY: a currency answer saved to `variables` keeps the rate it was worked out with until the note
	  is next saved; rates arriving re-draw answers but never save a note by themselves.
	→ NOTE: tests never reach the network: nothing sets the hook there, and the rates come from the
	  fixture `ecb-fixture.ts`.
*/

import { err } from '../../sheets/engine/values'
import type { CellError } from '../../sheets/model'

/** One day's rates. */
export interface Rates {
	/** The day the rates are for, `2026-12-11` (the ECB's date, not the day they were fetched). */
	readonly date: string
	/** Units of each currency one euro buys (`USD: 1.0412`); the euro itself is 1. */
	readonly perEuro: Readonly<Record<string, number>>
	/** When they were fetched, in ms since the epoch: what "fetch again after a day" counts from. */
	readonly fetchedAt: number
}

/** How the error for a conversion with no rates begins, so an answer can say "no rates yet" (`isNoRates`). */
const noRates = 'No currency rates'

/** Whether an error's message is the one for a currency conversion with no rates on the device. */
export const isNoRates = (message: string): boolean => message.startsWith(noRates)

/** Who publishes the rates, for the setting and the hover. */
export const ratesProvider = 'the European Central Bank'

/** The ECB's daily reference rates, as XML. The request carries nothing about the user or the note. */
export const ratesUrl = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'

/** Rates are fetched again once they are this old (the ECB publishes once a working day). */
export const refreshAfterMs = 12 * 60 * 60 * 1000

/** After a failed fetch, the next try waits this long, so an offline device doesn't ask on every keystroke. */
export const retryAfterMs = 60 * 60 * 1000

/** Rates for a day this many days before today are called out of date on hover. */
export const staleAfterDays = 4

/** The state the plugin sets: whether fetching is on, the rates, and the hook that fetches. */
const state: {
	enabled: boolean
	rates: Rates | null
	/** The newest rates' day seen in a saved value (`noteNewerRates`): rates older than it are due. */
	newerSeen: string | null
	needed: (() => void) | null
	listeners: Set<() => void>
} = { enabled: true, rates: null, newerSeen: null, needed: null, listeners: new Set() }

/** The rates note maths uses now, or null before any have arrived. */
export const currentRates = (): Rates | null => state.rates

/** Sets the rates (fetched, or read from the device's cache) and tells every listener. */
export function setRates(rates: Rates | null) {
	state.rates = rates
	if (rates === null || (state.newerSeen !== null && rates.date >= state.newerSeen)) state.newerSeen = null
	for (const listener of state.listeners) listener()
}

/**
 * Whether currency conversion may fetch rates (the setting). When off, conversions still use rates
 * already on the device, so turning it off never changes an answer by itself.
 */
export function setCurrencyFetching(enabled: boolean) {
	state.enabled = enabled
}

/** Whether currency rates may be fetched. */
export const currencyFetching = (): boolean => state.enabled

/** Sets the hook called when a conversion needs rates that are missing or due a refresh; null removes it. */
export function onRatesNeeded(needed: (() => void) | null) {
	state.needed = needed
}

/** Calls `listener` whenever the rates change. @returns a function that stops it */
export function onRatesChanged(listener: () => void): () => void {
	state.listeners.add(listener)
	return () => state.listeners.delete(listener)
}

/**
 * Whether rates are due to be fetched again at `now`: none yet, fetched a day ago, or of a day older than one
 * another device has saved a value with (`noteNewerRates`).
 */
export const ratesAreDue = (rates: Rates | null, now: number): boolean =>
	rates === null || now - rates.fetchedAt >= refreshAfterMs || (state.newerSeen !== null && rates.date < state.newerSeen)

/**
 * Records that another device saved a value with rates of `date`, newer than this device's, so they are due
 * now (`variables/older-saves.ts`). Side effect: asks for rates, as a conversion would.
 */
export function noteNewerRates(date: string) {
	if (state.newerSeen === null || date > state.newerSeen) state.newerSeen = date
	if (state.enabled && ratesAreDue(state.rates, Date.now())) state.needed?.()
}

/**
 * Euros per one unit of a currency, by today's rates.
 * Side effect: when the rates are missing or due a refresh, asks the plugin to fetch them (it decides
 * whether it may, and how often).
 * @returns the euros, or `#N/A` saying why there is no rate: none yet, fetching is off, or the rates
 *   have no such currency
 */
export function euroPer(code: string): number | CellError {
	if (code === 'EUR') return 1
	const { rates } = state
	if (state.enabled && ratesAreDue(rates, Date.now())) state.needed?.()
	if (!rates) {
		return err(
			'#N/A',
			state.enabled
				? `${noRates} yet: they are fetched from ${ratesProvider} the first time a note converts a currency.`
				: `${noRates}: fetching them is turned off in Oxidian's settings (Writing, Inline maths).`
		)
	}
	const perEuro = rates.perEuro[code]
	if (perEuro === undefined || !(perEuro > 0)) return err('#N/A', `The rates from ${ratesProvider} have no rate for ${code}.`)
	return 1 / perEuro
}

/**
 * What hovering a currency answer says: the rates' date and who published them, and whether they are out of
 * date (offline, or fetching turned off). Null before any rates have arrived.
 * @param today - today as `YYYY-MM-DD`
 */
export function ratesNote(today: string): string | null {
	const { rates } = state
	if (!rates) return null
	const age = Math.round((Date.parse(today) - Date.parse(rates.date)) / 86_400_000)
	const why = state.enabled ? 'they could not be updated' : "fetching them is turned off in Oxidian's settings"
	const stale = age > staleAfterDays ? `, ${age} days old: ${why}` : ''
	return `Rates of ${rates.date} from ${ratesProvider}${stale}`
}

/*
	──────────────────────────────
	      Reading the ECB's XML
	──────────────────────────────
*/

/** The day in the ECB's XML: `<Cube time="2026-12-11">`. */
const timePattern = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/
/** One rate: `<Cube currency="USD" rate="1.0412"/>`, either attribute first. */
const ratePattern = /<Cube\s+(?:currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]|rate=['"]([\d.]+)['"]\s+currency=['"]([A-Z]{3})['"])/g

/**
 * The rates in the ECB's daily XML.
 * @param fetchedAt - when it was fetched, in ms since the epoch
 * @returns the rates, or null when the text holds no day or no rate (an error page, a changed format)
 */
export function readEcbRates(xml: string, fetchedAt: number): Rates | null {
	const date = timePattern.exec(xml)?.[1]
	if (!date) return null
	const perEuro: Record<string, number> = { EUR: 1 }
	for (const match of xml.matchAll(ratePattern)) {
		const code = match[1] ?? match[4]
		const rate = Number(match[2] ?? match[3])
		if (rate > 0) perEuro[code] = rate
	}
	return Object.keys(perEuro).length > 1 ? { date, perEuro, fetchedAt } : null
}

/** Whether a value read back from the device's cache is rates this module wrote: a date, a map of positive numbers, a time. */
export function isRates(value: unknown): value is Rates {
	if (typeof value !== 'object' || value === null) return false
	const { date, perEuro, fetchedAt } = value as Partial<Rates>
	if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof fetchedAt !== 'number') return false
	if (typeof perEuro !== 'object' || perEuro === null) return false
	return Object.values(perEuro).every((rate) => typeof rate === 'number' && rate > 0)
}
