/*
	──────────────────────────────
	   Converting an answer's unit
	──────────────────────────────
	The answer menu's "Convert to…" (`answer-menu.ts`): the units a quantity can be written in, and the
	edit that converts a calculation by writing ` in <unit>` before its `=` ([[Unit conversions]]).

	→ KEY: the list is the unit table's own (`math/units/table.ts`), checked through `parseUnit`, so it
	  only ever offers a unit the calculation will read back. Prefixed units are a few everyday ones
	  (`km`, `mL`, `GB`), not every prefix the table accepts (nobody converts to hectoseconds).
	→ NOTE: a temperature keeps its kind: a reading converts to readings (°C, °F, K) and a difference of
	  degrees to differences (Δ°C, Δ°F, K); `in` refuses the other way.
*/

import { currencyCodes } from '../math/units/currency-units'
import { sameDimension } from '../math/units/dimension'
import { units, type TemperatureKind, type UnitDef } from '../math/units/table'
import { isUnitProblem, parseUnit, type Unit } from '../math/units/unit'
import { isRich } from '../math/value'
import { parseStrict } from './expression'
import type { Query } from './scan'

/** A change to a text: replace `from`…`to` with `insert`. */
export interface TextChange {
	from: number
	to: number
	insert: string
}

/** The everyday prefixed forms offered, by the unit they go on; any other prefixed unit is still typed by hand. */
const everydayPrefixes: Readonly<Record<string, readonly string[]>> = {
	m: ['k', 'c', 'm', 'µ', 'n'],
	g: ['k', 'm', 'µ'],
	s: ['m', 'µ', 'n'],
	L: ['c', 'm'],
	B: ['k', 'M', 'G', 'T', 'Ki', 'Mi', 'Gi', 'Ti'],
	bit: ['k', 'M', 'G'],
	W: ['k', 'M', 'G'],
	J: ['k', 'M'],
	Wh: ['k', 'M'],
	cal: ['k'],
	Pa: ['k', 'M', 'h'],
	Hz: ['k', 'M', 'G'],
	A: ['m'],
	V: ['m', 'k'],
	N: ['k']
}

/** Units written as products or quotients that people convert to, beside the table's named ones. */
const compoundUnits = ['m^2', 'km^2', 'cm^2', 'ft^2', 'in^2', 'mi^2', 'm^3', 'cm^3', 'ft^3', 'm/s', 'km/h', 'ft/s']

/** Every unit offered, in the table's order: named, then prefixed, then compound; currencies last. */
function offeredUnits(): string[] {
	const offered: string[] = []
	for (const def of units) {
		offered.push(def.symbol)
		for (const prefix of everydayPrefixes[def.symbol] ?? []) offered.push(`${prefix}${def.symbol}`)
	}
	return [...offered, ...compoundUnits, ...currencyCodes]
}

/** A unit's temperature kind when it is a single temperature unit (`°C`, `Δ°F`, `K`), else null. */
function temperatureKind(unit: Unit): TemperatureKind | null {
	const [only] = unit.parts
	return unit.parts.length === 1 && only.power === 1 ? (only.named.unit.temperature ?? null) : null
}

/** Whether a temperature of kind `to` can be what one of kind `from` is converted to (K is both a reading and a difference). */
function sameTemperatureKind(from: TemperatureKind | null, to: TemperatureKind | null): boolean {
	if (from === null || to === null) return from === to
	return from === to || from === 'absolute' || to === 'absolute'
}

/**
 * @description The units an answer can be converted to: those measuring what its unit measures, other than
 * its own unit. Empty for anything but a quantity with a unit.
 * @param value - the answer's value
 * @example conversionUnits(quantity(5, 'km')) // ['m', 'cm', 'mm', 'µm', 'nm', 'Å', 'in', 'ft', 'yd', 'mi', …]
 */
export function conversionUnits(value: unknown): string[] {
	if (!isRich(value) || value.kind !== 'quantity' || value.unit === '') return []
	const own = parseUnit(value.unit)
	if (!own || isUnitProblem(own)) return []
	const kind = temperatureKind(own)
	const offered: string[] = []
	for (const text of offeredUnits()) {
		const unit = parseUnit(text, false)
		if (!unit || isUnitProblem(unit) || unit.text === own.text || offered.includes(unit.text)) continue
		if (!sameDimension(unit.dimension, own.dimension) || !sameTemperatureKind(kind, temperatureKind(unit))) continue
		offered.push(unit.text)
	}
	return offered
}

/**
 * @description The edit that converts a calculation's answer to `unit`: ` in <unit>` written after its
 * maths, before its `=`; a conversion already at its end is replaced (`5 km in ft` → `5 km in mi`). Null
 * for a formula or LaTeX, which read units only through values and functions.
 * @param query - the calculation, placed in the text the change is for
 */
export function conversionChange(query: Query, unit: string): TextChange | null {
	if (query.formula || query.latex) return null
	const end = query.start + query.expression.length
	const node = parseStrict(query.expression)
	const from = node?.type === 'convert' ? query.start + node.operand.end : end
	return { from, to: end, insert: ` in ${unit}` }
}

/** The table's definition of a unit symbol, for its full name in the list (`mi`: mile). */
export function unitName(text: string): string | null {
	const unit = parseUnit(text, false)
	if (!unit || isUnitProblem(unit) || unit.parts.length !== 1 || unit.parts[0].power !== 1) return null
	const { named } = unit.parts[0]
	const def: UnitDef = named.unit
	return `${named.prefix?.name ?? ''}${def.name}`
}
