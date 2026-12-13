import { sameValue } from '../math/compare'
import { currentRates, noteNewerRates } from '../math/units/currency'
import { isCurrencyCode } from '../math/units/currency-units'
import { isRich } from '../math/value'
import { childNodes, type Node } from '../sheets/engine/parse'
import { evaluate, parseStrict, storedValue, type Resolver } from './expression'
import { holdsPaperNotation } from './note-syntax/notation'
import { asksForFormulaAnswer } from './scan'

/*
	──────────────────────────────
	   Saves other devices made
	──────────────────────────────
	Two devices of one vault can save the same note differently, and each saves again when the other's
	save arrives, so a difference between them rewrites the note on every sync for as long as both run.
	Three differences units and dates bring ([[Unit conversions]]), and one the paper notation brings ([[Maths notation in
	calculations]], [[Port Tahoe Math extras]]), each kept off here by leaving the other device's
	save alone where it means the same thing (`frontmatter.ts` `nextVariables`):

	- An older Oxidian, which reads no units, saves an assignment of `5 km` as the text "5 km", of
	  `10 km / 2 km` as that text, and of `TODAY()` as its serial number. Those stay as they are: other
	  notes read them as that older version does, and they are rewritten once the value changes. Likewise
	  `3²`, `2 · 3`, `20% of 150`, `5!` or `half of 10`, which an older version saves as their text, and what
	  only the one maths language reads in a note (rule 27): `50%`, `2 & 3`, `5.`, `ROUND(2.5,)`. And a value
	  holding a formula that asks for its answer (`$\frac12$ =`, `$\frac12$ = 0.5`), whose answer this version
	  gives the variable (`scan.ts` `Assignment.asking`).
	- An older Oxidian, which reads no ISO dates, answers an assignment of date arithmetic wrongly as a number:
	  `2026-12-24 - 2026-12-01` as 2026 - 12 - 24 - 2026 - 12 - 1, that is -49, where this version saves 23.
	  That number is told by working the assignment's text out the older way (`olderDateReading`: each date
	  as the three numbers it read), and stays as it is like the others.
	- Two devices whose currency rates are of different days work out different amounts. A money value's
	  `variables exact` entry is stamped with its rates' day (`1776.19 DKK @2026-12-11`), and a device
	  whose rates are older than the stamp leaves the entry to the device that has newer ones, and asks
	  for rates. So a currency answer keeps its rate until the note is edited on a device that is up to date.

	→ KEY: **Save variables again** replaces an older version's saves (`frontmatter.ts` `SaveOptions`), as the
	  person asked for every note in the new form. This version never saves on a change to the saved
	  variables alone (`sync.ts`) and keeps whatever older text another device writes back, so nothing goes
	  back and forth. Saves of newer devices (rates of another day) stay left alone.
	→ NOTE: a saved text is worked out on its own, with no variables, so an assignment reading one (`2 $y`,
	  `$d * 2 km`, `$start - 2026-12-01`) can't be told to mean the same value, and two such devices still
	  rewrite each other.
*/

/** A resolver with no variables and no references: an older version's saved text is read on its own. */
const nothing: Resolver = {
	variable: (name) => ({ error: `$${name} is not assigned` }),
	reference: () => ({ error: 'No references here' })
}

/**
 * Whether a saved text holds the notation only newer versions read: a unit, a conversion or an ISO date, the
 * paper notation, a percentage or a question in words (`holdsPaperNotation`), or what the one maths language
 * added to a note (`holdsOneLanguageNotation`).
 */
function holdsNewerNotation(node: Node, text: string): boolean {
	return holdsUnitNotation(node) || holdsPaperNotation(node, text) || holdsOneLanguageNotation(node, text)
}

/**
 * Whether a tree holds what a note reads only since the one maths language (rule 27), where an older version
 * saved the assignment's text: a percentage (`50%`), `&` or a comparing `=`, an empty argument, a number ending
 * in its point (`5.`), or a note's cells without braces (`Budget:A4`).
 */
function holdsOneLanguageNotation(node: Node, text: string): boolean {
	const written = text.slice(node.start, node.end)
	const own =
		node.type === 'percent' ||
		node.type === 'empty' ||
		(node.type === 'binary' && (node.op === '&' || node.op === '=')) ||
		(node.type === 'number' && written.endsWith('.')) ||
		(node.type === 'external' && !written.startsWith('{{'))
	return own || childNodes(node).some((child) => holdsOneLanguageNotation(child, text))
}

/** Whether a tree holds a unit, a conversion or an ISO date. */
function holdsUnitNotation(node: Node): boolean {
	const date = node.type === 'value' && isRich(node.value) && node.value.kind === 'date'
	return date || node.type === 'unit' || node.type === 'convert' || childNodes(node).some(holdsUnitNotation)
}

/**
 * An ISO date's digits, wherever they stand. Spacing out the dashes keeps the older parser's numbers and minuses
 * outside quoted text; inside it (`LEN("2026-12-24")`) the text changes, so such an assignment isn't recognised
 * and its two saves still differ, the safe way round.
 */
const isoDate = /(\d{4})-(\d{2})-(\d{2})/g

/**
 * The value an older Oxidian, which reads no ISO dates, saved for an assignment's text: the text worked out with
 * each date read as it read it, three numbers subtracted (`2026-12-24` as `2026 - 12 - 24`). Undefined when the
 * text holds no date, or has no value that way (it reads a `$variable`: the text is worked out on its own, see the
 * note above).
 */
function olderDateReading(written: string): unknown {
	if (!isoDate.test(written)) return undefined
	const node = parseStrict(written.replace(isoDate, '$1 - $2 - $3'))
	const read = node && evaluate(node, nothing)
	return read && 'value' in read ? storedValue(read.value) : undefined
}

/**
 * Whether a variable's `variables` entry is what an older Oxidian saves for the value this version worked
 * out: the assignment's text, when that text reads (with units or the paper notation) as the very same value
 * (`"5 km"` for 5 km, `"10 km / 2 km"` for 5, `"3²"` for 9), a date function's serial for its date, or its wrong
 * number for date arithmetic (`olderDateReading`). A hand edit (`banana`) isn't one.
 * @param written - the assignment's text, when the caller has it; without it an older version's date arithmetic
 *   can't be told
 */
export function savedByOlderVersion(stored: unknown, value: unknown, written?: string): boolean {
	if (typeof stored === 'number') {
		if (isRich(value) && value.kind === 'date' && stored === storedValue(value.serial)) return true
		return written !== undefined && olderDateReading(written) === stored
	}
	if (typeof stored !== 'string') return false
	// An older version saved a value holding a formula that asks for its answer (`**$r = $\frac12$ =**`), or has it
	// written after it (`$\frac12$ = 0.5`), as its text, where this one gives the variable the answer. Only that text,
	// exactly as written: any other older text (`$a × 2`) is rewritten once its value changes, as the others are.
	if (written !== undefined && stored === written && asksForFormulaAnswer(written)) return true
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
