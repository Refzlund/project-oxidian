/*
	──────────────────────────────
	        Reading unit names
	──────────────────────────────
	One map from every name a unit is read by to the unit and prefix it means, built once from the
	table (`table.ts`) and the currencies (`currency.ts`). Looking a name up is one map read, so the
	tokenizer can ask at every number it meets.

	→ GOTCHA: a prefixed name that is already another unit's name keeps that unit (`ft` is the foot, not
	  femto-tonnes: the tonne takes no prefix, and the table is built so a clash throws). The test
	  `units.test.ts` names every unit and every collision rule.
*/

import { currencyUnits, isCurrencyCode, kroner } from './currency-units'
import { ambiguousNames, expressionNames, prefixesOf, units, type Prefix, type UnitDef } from './table'

/** A unit as written once: a unit and the prefix in front of it, if any. */
export interface NamedUnit {
	readonly unit: UnitDef
	readonly prefix: Prefix | null
}

/** What a name reads as. */
export type NameReading =
	/** One unit, perhaps prefixed. `note` says how it was read when that isn't obvious. */
	| { readonly kind: 'unit'; readonly named: NamedUnit; readonly note?: string }
	/** A unit expression of its own (`kph` is `km/h`). */
	| { readonly kind: 'expression'; readonly text: string; readonly note?: string }
	/** A name refused with a reason (`ton`: US or UK?). */
	| { readonly kind: 'ambiguous'; readonly problem: string }

/** Every name, exactly as written. */
const exactNames = new Map<string, NameReading>()

/** Adds a name, refusing a second meaning for it. */
function add(name: string, reading: NameReading) {
	const existing = exactNames.get(name)
	if (existing) throw new Error(`Unit table: "${name}" names two units`)
	exactNames.set(name, reading)
}

/** The unit's own names: its symbol and aliases (prefixable), its words (with prefix names when prefixable). */
function addUnit(unit: UnitDef) {
	const symbols = [unit.symbol, ...(unit.aliases ?? [])]
	const words = unit.words ?? []
	for (const symbol of symbols) add(symbol, { kind: 'unit', named: { unit, prefix: null }, note: unit.note })
	for (const word of words) if (!symbols.includes(word)) add(word, { kind: 'unit', named: { unit, prefix: null }, note: unit.note })
}

/** A unit's prefixed names: `km`, `kilometres`; added after every bare name, so a bare name wins a clash. */
function addPrefixed(unit: UnitDef) {
	if (!unit.prefixes) return
	const symbols = [unit.symbol, ...(unit.aliases ?? [])]
	for (const prefix of prefixesOf[unit.prefixes]) {
		const reading: NameReading = { kind: 'unit', named: { unit, prefix } }
		// The micro sign and the Greek mu look alike, so both are read. Sheets' plain `u` is not: `um`, `us`.
		const prefixSymbols = prefix.symbol === 'µ' ? ['µ', 'μ'] : [prefix.symbol]
		const prefixNames = prefix.name === 'deca' ? ['deca', 'deka'] : [prefix.name]
		for (const symbol of symbols) for (const written of prefixSymbols) addIfFree(`${written}${symbol}`, reading)
		for (const word of unit.words ?? []) for (const name of prefixNames) addIfFree(`${name}${word}`, reading)
	}
}

/**
 * A prefixed name, unless a bare unit already has it. Bare names are added first and win: `ft` stays the
 * foot even if some unit had both `f` and `t`.
 */
function addIfFree(name: string, reading: NameReading) {
	if (exactNames.has(name)) shadowed.push(name)
	else exactNames.set(name, reading)
}

/** Prefixed names left out because another unit already has the name, for the tests to check. */
const shadowed: string[] = []

for (const unit of [...units, ...currencyUnits]) addUnit(unit)
for (const unit of units) addPrefixed(unit)
for (const [name, expression] of Object.entries(expressionNames)) add(name, { kind: 'expression', text: expression.text, note: expression.note })
for (const [name, problem] of Object.entries(ambiguousNames)) add(name, { kind: 'ambiguous', problem })
for (const name of kroner.names) add(name, { kind: 'expression', text: kroner.code, note: kroner.note })

/**
 * Names never read, in any case: `pm` is a time of day far more often than picometres (`5 pm`), as `am`
 * is never attometres (the metric prefixes stop at femto). Picometres are written `picometres`.
 */
const neverRead: ReadonlySet<string> = new Set(['pm'])
for (const name of neverRead) exactNames.delete(name)

/**
 * Names read without regard to case, each mapped to its one meaning; a lower-case form two names share
 * (`ms`: milli- or megasecond) is left out, as are single letters, currencies and `in`.
 */
const foldedNames = new Map<string, { name: string; reading: NameReading } | null>()
for (const [name, reading] of exactNames) {
	const money = reading.kind === 'unit' ? reading.named.unit.currency : reading.kind === 'expression' && isCurrencyCode(reading.text)
	if ([...name].length < 2 || name === 'in' || money) continue
	const folded = name.toLowerCase()
	if (neverRead.has(folded)) continue
	const seen = foldedNames.get(folded)
	foldedNames.set(folded, seen === undefined ? { name, reading } : seen && sameReading(seen.reading, reading) ? seen : null)
}

/** Whether two readings mean the same unit (two names of one unit share a folded form harmlessly). */
function sameReading(a: NameReading, b: NameReading): boolean {
	if (a.kind === 'unit' && b.kind === 'unit') return a.named.unit === b.named.unit && a.named.prefix === b.named.prefix
	return a.kind === 'expression' && b.kind === 'expression' && a.text === b.text
}

/** How a unit is written in answers: its prefix and symbol (`km`, `µs`). */
export const namedText = (named: NamedUnit): string => `${named.prefix?.symbol ?? ''}${named.unit.symbol}`

/**
 * What a name reads as: exactly as written first, then without regard to case (`KB` is read as `kB`, with a
 * note saying so); null when it is no unit's name.
 * @param foldCase - also match without regard to case; CONVERT's unit codes are case-sensitive, as in Sheets
 */
export function lookUpName(name: string, foldCase = true): NameReading | null {
	const exact = exactNames.get(name)
	if (exact || !foldCase) return exact ?? null
	const folded = foldedNames.get(name.toLowerCase())
	if (!folded) return null
	const shown = folded.reading.kind === 'unit' ? namedText(folded.reading.named) : folded.name
	return { ...folded.reading, note: `${name} was read as ${shown}${describeReading(folded.reading)}; write ${shown} to be sure` } as NameReading
}

/** ` (kilobyte)` for a unit reading, for a note. */
function describeReading(reading: NameReading): string {
	if (reading.kind !== 'unit') return ''
	return ` (${reading.named.prefix?.name ?? ''}${reading.named.unit.name})`
}

/** Every name read exactly, for the tests. */
export const allNames = (): ReadonlyMap<string, NameReading> => exactNames

/** The prefixed names another unit's name took, for the tests (`shadowedNames`). */
export const shadowedNames = (): readonly string[] => shadowed
