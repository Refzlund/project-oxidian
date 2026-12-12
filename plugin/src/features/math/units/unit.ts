/*
	──────────────────────────────
	      Unit expressions
	──────────────────────────────
	A unit as note maths writes it: one name (`km`), or names multiplied, divided and raised to whole
	powers (`m/s^2`, `kg·m²`, `J/(kg·K)`), with no spaces inside. Reading one gives its parts and its
	canonical text, which is what a quantity holds (`math/value.ts`) and what answers and saved values
	are written with.

	Canonical text: the parts in the order written, products joined by `·`, powers as `^2`, and what
	follows a `/` in brackets when it is more than one part: `kg·m/s^2`, `J/(kg·K)`, `s^-1`.

	→ KEY: after `/`, every part up to the next `/` is divided by (`J/kg·K` is `J/(kg·K)`), as physics
	  writes it.
	→ NOTE: a length written straight after with a 2 or 3 is squared or cubed, as Sheets' CONVERT reads
	  it (`m2`, `ft3`); `sq ft` and `cubic metres` are too.
*/

import { combine, dimensionless, type Dimension } from './dimension'
import { lookUpName, namedText, type NamedUnit } from './names'
import { multiwordStarts, powerWords } from './table'

/** One part of a unit expression: a named unit to a whole power (`s^-2`). */
export interface UnitPart {
	readonly named: NamedUnit
	readonly power: number
}

/** A unit expression, read. */
export interface Unit {
	/** Its parts, each named unit once, in the order first written; none for a plain number. */
	readonly parts: readonly UnitPart[]
	/** Its canonical text (`km/h`); `''` for a plain number. */
	readonly text: string
	/** What it measures. */
	readonly dimension: Dimension
	/** Notes on how names were read (`KB` as `kB`, `gal` as the US gallon), for the hover. */
	readonly notes: readonly string[]
}

/** A unit that couldn't be read, and why (`ton`: US or UK?). */
export interface UnitProblem {
	readonly problem: string
}

/** What reading a unit gives. */
export type UnitReading = Unit | UnitProblem

/** Whether a reading is a problem rather than a unit. */
export const isUnitProblem = (reading: UnitReading): reading is UnitProblem => 'problem' in reading

/** The unit of a plain number. */
export const noUnit: Unit = { parts: [], text: '', dimension: dimensionless, notes: [] }

/*
	──────────────────────────────
	         Building units
	──────────────────────────────
*/

/** A part's dimension: its unit's, to its power. */
const partDimension = (part: UnitPart): Dimension => part.named.unit.dimension.map((p) => p * part.power)

/** Whether two parts are the same named unit (`km` and `km`, not `km` and `m`). */
export const sameNamed = (a: NamedUnit, b: NamedUnit): boolean => a.unit === b.unit && a.prefix === b.prefix

/**
 * A unit from its parts: equal named units merged (`m·m` is `m^2`), zero powers dropped, text and dimension
 * worked out.
 */
export function unitOf(parts: readonly UnitPart[], notes: readonly string[] = []): Unit {
	const merged: UnitPart[] = []
	for (const part of parts) {
		const same = merged.findIndex((existing) => sameNamed(existing.named, part.named))
		if (same === -1) merged.push(part)
		else merged[same] = { named: part.named, power: merged[same].power + part.power }
	}
	const kept = merged.filter((part) => part.power !== 0)
	const dimension = kept.reduce<Dimension>((total, part) => combine(total, 1, partDimension(part), 1), dimensionless)
	return { parts: kept, text: unitText(kept), dimension, notes: [...new Set(notes)] }
}

/** One part's text: `km`, `s^2`. */
function partText(named: NamedUnit, power: number): string {
	const name = namedText(named)
	return power === 1 ? name : `${name}^${power}`
}

/** The canonical text of a unit's parts (see the module note). */
function unitText(parts: readonly UnitPart[]): string {
	const above = parts.filter((part) => part.power > 0)
	const below = parts.filter((part) => part.power < 0)
	if (above.length === 0) return below.map((part) => partText(part.named, part.power)).join('·')
	const top = above.map((part) => partText(part.named, part.power)).join('·')
	if (below.length === 0) return top
	const bottom = below.map((part) => partText(part.named, -part.power)).join('·')
	return below.length === 1 ? `${top}/${bottom}` : `${top}/(${bottom})`
}

/** A unit raised to a power: each part's power multiplied (`(m/s)^2` is `m^2/s^2`). */
export const unitPower = (unit: Unit, power: number): Unit =>
	unitOf(
		unit.parts.map((part) => ({ named: part.named, power: part.power * power })),
		unit.notes
	)

/** The product of two units, with neither merged into the other beyond equal names (`km·m` stays). */
export const unitProduct = (a: Unit, b: Unit, bPower = 1): Unit =>
	unitOf([...a.parts, ...b.parts.map((part) => ({ named: part.named, power: part.power * bPower }))], [...a.notes, ...b.notes])

/*
	──────────────────────────────
	          Reading units
	──────────────────────────────
*/

/** The characters a unit name is made of: letters, `°`, `′`, `″`, `Δ`, `µ`, `Ω`, `€` and the like, `_`, and `-` between letters. */
const namePattern = /(?:[\p{L}°′″Δµμ℃℉ΩÅ€£¥₹₩_]|-(?=\p{L}))+/uy

/** Superscript digits and minus, as written in `m²`, `s⁻¹`. */
const superscripts: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' }
const superscriptPattern = /[⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/y
const caretPowerPattern = /\^(-?\d{1,2})(?![\d.])/y
/** A Sheets-style power straight after a length: `m2`, `ft3`. */
const trailingPowerPattern = /([23])/y

/** A name read at a place, and where it ends. */
interface NameAt {
	readonly reading: UnitReading
	readonly end: number
	/** The name as written, to tell `in` from the conversion keyword. */
	readonly written: string
}

/** The run of name characters at `at`, or null. */
function runAt(text: string, at: number): { run: string; end: number } | null {
	namePattern.lastIndex = at
	const match = namePattern.exec(text)
	return match ? { run: match[0], end: namePattern.lastIndex } : null
}

/**
 * The unit name at `at`: the longest of up to three words for names with spaces (`fl oz`, `degrees
 * Celsius`, `square feet`), else one word; `kr.` with its dot. Null when there's no unit's name there.
 */
function nameAt(text: string, at: number, foldCase: boolean): NameAt | null {
	const first = runAt(text, at)
	if (!first) return null

	if (multiwordStarts.has(first.run)) {
		const words = [first]
		for (let i = 0; i < 2; i++) {
			const last = words[words.length - 1]
			if (text[last.end] !== ' ') break
			const next = runAt(text, last.end + 1)
			if (!next) break
			words.push({ run: `${last.run} ${next.run}`, end: next.end })
		}
		for (const candidate of words.slice(1).reverse()) {
			const reading = readName(candidate.run, foldCase)
			if (reading) return { reading, end: candidate.end, written: candidate.run }
		}
	}

	if (first.run === 'kr' && text[first.end] === '.' && !/[\p{L}\p{N}]/u.test(text[first.end + 1] ?? '')) {
		return { reading: readName('kr.', foldCase) ?? { problem: 'kr.' }, end: first.end + 1, written: 'kr.' }
	}
	const reading = readName(first.run, foldCase)
	return reading ? { reading, end: first.end, written: first.run } : null
}

/** A whole name (or `sq ft`-style power words) as a unit reading, or null when it's no unit's name. */
function readName(name: string, foldCase: boolean): UnitReading | null {
	const space = name.indexOf(' ')
	if (space > 0 && name.slice(0, space) in powerWords) {
		const base = readName(name.slice(space + 1), foldCase)
		if (!base || isUnitProblem(base) || base.parts.length !== 1 || base.parts[0].named.unit.dimension[0] !== 1) return null
		return unitPower(base, powerWords[name.slice(0, space)])
	}
	const found = lookUpName(name, foldCase)
	if (!found) return null
	switch (found.kind) {
		case 'ambiguous':
			return { problem: found.problem }
		case 'expression': {
			// The name's own note only: `gal_US` says what it means, so the US gallon's "write gal_UK" isn't needed.
			const inner = parseUnit(found.text, foldCase)
			if (!inner || isUnitProblem(inner)) return inner
			return { ...inner, notes: found.note ? [found.note] : [] }
		}
		case 'unit':
			return unitOf([{ named: found.named, power: 1 }], found.note ? [found.note] : [])
	}
}

/** The power written straight after a unit part at `at` (`^2`, `²`, `^-1`, and `2`/`3` after a length), and where it ends. */
function powerAt(text: string, at: number, length: boolean): { power: number; end: number } | null {
	caretPowerPattern.lastIndex = at
	const caret = caretPowerPattern.exec(text)
	if (caret) return { power: Number(caret[1]), end: caretPowerPattern.lastIndex }
	superscriptPattern.lastIndex = at
	const raised = superscriptPattern.exec(text)
	if (raised) return { power: Number([...raised[0]].map((c) => superscripts[c]).join('')), end: superscriptPattern.lastIndex }
	if (!length) return null
	trailingPowerPattern.lastIndex = at
	const trailing = trailingPowerPattern.exec(text)
	return trailing ? { power: Number(trailing[1]), end: trailingPowerPattern.lastIndex } : null
}

/** One factor of a unit expression at `at`: a name or a bracketed expression, with its power. */
function factorAt(text: string, at: number, foldCase: boolean): NameAt | null {
	if (text[at] === '(') {
		const inner = expressionAt(text, at + 1, foldCase)
		if (!inner || text[inner.end] !== ')') return null
		const power = powerAt(text, inner.end + 1, false)
		if (!power || isUnitProblem(inner.reading)) return { ...inner, end: power?.end ?? inner.end + 1 }
		return { reading: unitPower(inner.reading, power.power), end: power.end, written: text.slice(at, power.end) }
	}
	const name = nameAt(text, at, foldCase)
	if (!name) return null
	if (isUnitProblem(name.reading)) return name
	const isLength =
		name.reading.parts.length === 1 &&
		name.reading.parts[0].power === 1 &&
		name.reading.dimension[0] === 1 &&
		name.reading.dimension.every((p, i) => i === 0 || p === 0)
	const power = powerAt(text, name.end, isLength)
	if (!power) return name
	return { reading: unitPower(name.reading, power.power), end: power.end, written: text.slice(at, power.end) }
}

/** A unit expression at `at`: factors joined by `*`, `·` and `/` with no spaces (see the module note on `/`). */
function expressionAt(text: string, at: number, foldCase: boolean): NameAt | null {
	const first = factorAt(text, at, foldCase)
	if (!first) return null
	if (isUnitProblem(first.reading)) return first
	let unit: Unit = first.reading
	let end = first.end
	let dividing = false
	for (;;) {
		const op = text[end]
		if (op !== '*' && op !== '·' && op !== '/') break
		const next = factorAt(text, end + 1, foldCase)
		// `5 km/2` and `3 m*$x`: the operator isn't part of the unit.
		if (!next) break
		if (isUnitProblem(next.reading)) return next
		if (op === '/') dividing = true
		unit = unitProduct(unit, next.reading, dividing ? -1 : 1)
		end = next.end
	}
	return { reading: unit, end, written: text.slice(at, end) }
}

/**
 * The unit written at `at` in a text, and where it ends; null when no unit's name starts there.
 * @returns `written` is the text read, so a caller can tell the inch `in` from the keyword
 */
export function readUnitAt(text: string, at: number): { reading: UnitReading; end: number; written: string } | null {
	return expressionAt(text, at, true)
}

/** Units already read, by text (and by `foldCase`): a calculation reads the same units again and again. */
const parsed = new Map<string, UnitReading | null>()

/**
 * A whole text as a unit: `km/h`, `fl oz`, `J/(kg·K)`. Null when the text is not exactly a unit; a problem
 * when it names one that can't be read (`ton`).
 * @param foldCase - read a name that matches only without regard to case (`KB`), with a note; CONVERT doesn't
 */
export function parseUnit(text: string, foldCase = true): UnitReading | null {
	const key = foldCase ? text : `\0${text}`
	const cached = parsed.get(key)
	if (cached !== undefined) return cached
	if (text === '') return noUnit
	const read = expressionAt(text, 0, foldCase)
	const reading = read && read.end === text.length ? read.reading : null
	if (parsed.size > 2000) parsed.clear()
	parsed.set(key, reading)
	return reading
}
