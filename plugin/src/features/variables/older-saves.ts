import { sameValue } from '../math/compare'
import { currentRates, noteNewerRates } from '../math/units/currency'
import { isCurrencyCode } from '../math/units/currency-units'
import { isRich } from '../math/value'
import { childNodes, type Node } from '../sheets/engine/parse'
import { evaluate, parseStrict, storedValue, type Resolver } from './expression'
import { holdsPaperNotation } from './note-syntax/notation'

/*
	──────────────────────────────
	   Saves other devices made
	──────────────────────────────
	Two devices of one vault can save the same note differently, and each saves again when the other's
	save arrives, so a difference between them rewrites the note on every sync for as long as both run.
	Two differences units bring ([[Unit conversions]]), and one the paper notation brings ([[Maths notation in
	calculations]], [[Port Tahoe Math extras]]), each kept off here by leaving the other device's
	save alone where it means the same thing (`frontmatter.ts` `nextVariables`):

	- An older Oxidian, which reads no units, saves an assignment of `5 km` as the text "5 km", of
	  `10 km / 2 km` as that text, and of `TODAY()` as its serial number. Those stay as they are: other
	  notes read them as that older version does, and they are rewritten once the value changes. Likewise
	  `3²`, `2 · 3`, `20% of 150`, `5!` or `half of 10`, which an older version saves as their text.
	- Two devices whose currency rates are of different days work out different amounts. A money value's
	  `variables exact` entry is stamped with its rates' day (`1776.19 DKK @2026-12-11`), and a device
	  whose rates are older than the stamp leaves the entry to the device that has newer ones, and asks
	  for rates. So a currency answer keeps its rate until the note is edited on a device that is up to date.

	→ KEY: **Save variables again** replaces an older version's saves (`frontmatter.ts` `SaveOptions`), as the
	  person asked for every note in the new form. An older device then writes its text back only on a real
	  edit of the note, never on the change to the saved variables alone (`sync.ts`), and this version keeps
	  that text, so nothing goes back and forth. Saves of newer devices (rates of another day) stay left alone.
	→ NOTE: a saved text is worked out on its own, with no variables, so an assignment reading one (`2 $y`,
	  `$d * 2 km`) can't be told to mean the same value, and two such devices still rewrite each other.
	→ NOTE: an assignment of ISO-date arithmetic (`2026-12-24 - 2026-12-01`), which an older version
	  answered wrongly as a number, still differs between the two until the older one is updated.
*/

/** A resolver with no variables and no references: an older version's saved text is read on its own. */
const nothing: Resolver = {
	variable: (name) => ({ error: `$${name} is not assigned` }),
	reference: () => ({ error: 'No references here' })
}

/**
 * Whether a saved text holds the notation only newer versions read: a unit, a conversion or an ISO date, or the
 * paper notation, a percentage or a question in words (`holdsPaperNotation`).
 */
function holdsNewerNotation(node: Node, text: string): boolean {
	return holdsUnitNotation(node) || holdsPaperNotation(node, text)
}

/** Whether a tree holds a unit, a conversion or an ISO date. */
function holdsUnitNotation(node: Node): boolean {
	const date = node.type === 'value' && isRich(node.value) && node.value.kind === 'date'
	return date || node.type === 'unit' || node.type === 'convert' || childNodes(node).some(holdsUnitNotation)
}

/**
 * Whether a variable's `variables` entry is what an older Oxidian saves for the value this version worked
 * out: the assignment's text, when that text reads (with units or the paper notation) as the very same value
 * (`"5 km"` for 5 km, `"10 km / 2 km"` for 5, `"3²"` for 9), or a date function's serial for its date. A hand edit (`banana`) isn't one.
 */
export function savedByOlderVersion(stored: unknown, value: unknown): boolean {
	if (typeof stored === 'number') return isRich(value) && value.kind === 'date' && stored === storedValue(value.serial)
	if (typeof stored !== 'string') return false
	const node = parseStrict(stored)
	if (!node || !holdsNewerNotation(node, stored)) return false
	const read = evaluate(node, nothing)
	return 'value' in read && sameValue(read.value, value)
}

/** Whether a value is an amount of money: a quantity in one currency. */
const isMoney = (value: unknown): boolean => isRich(value) && value.kind === 'quantity' && isCurrencyCode(value.unit)

/** The rates' day a saved exact entry was stamped with (`… @2026-12-11`), or null. */
function stampOf(entry: unknown): string | null {
	return typeof entry === 'string' ? (/ @(\d{4}-\d{2}-\d{2})$/.exec(entry)?.[1] ?? null) : null
}

/**
 * Whether a variable's stored exact entry is the new one but for the rates stamp: one device stamped it and this
 * one has no rates, or rates of another day, for a value that needed none (`5 DKK`, `$5 + $3`). Writing the
 * entry again would only move the stamp, and two such devices would rewrite each other's save for ever.
 */
export function differsOnlyByStamp(storedExact: unknown, entry: string | undefined): boolean {
	if (typeof storedExact !== 'string' || entry === undefined) return false
	const unstamped = (text: string) => text.replace(/ @\d{4}-\d{2}-\d{2}$/, '')
	return storedExact !== entry && unstamped(storedExact) === unstamped(entry)
}

/** A money value's exact entry with the day of the rates it was worked out with; any other entry as it is. */
export function stampRates(entry: string | undefined, value: unknown): string | undefined {
	const rates = currentRates()
	return entry !== undefined && rates && isMoney(value) ? `${entry} @${rates.date}` : entry
}

/**
 * Whether a money value's saved entries are left to another device, whose rates are newer than this one's.
 * Side effect: when so, asks for rates (`noteNewerRates`), as this device's are out of date.
 */
export function yieldsToNewerRates(storedExact: unknown, value: unknown): boolean {
	const stamp = stampOf(storedExact)
	const rates = currentRates()
	if (!stamp || !rates || !isMoney(value) || rates.date >= stamp) return false
	noteNewerRates(stamp)
	return true
}
