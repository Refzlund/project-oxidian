/*
	──────────────────────────────
	      A view's Sort and Limit
	──────────────────────────────
	Bases' Sort and Limit as a calendar view applies them. The calendar orders its entries by time, so the
	view's Sort decides only between entries that start at the same moment (two all-day entries on one day,
	two meetings at 09:00); the Limit keeps the first entries in the Sort's order, as Obsidian keeps the
	first results. One reading for the plugin and the companion app; the app's Kotlin port (Views.kt)
	mirrors it and is tested on examples.json's `views`.

	→ KEY: values of one kind compare as Obsidian 1.15.1 compares them (app.js `applySort`): numbers by size,
	  false before true, texts with numbers in them read as numbers and capitals and accents ignored (its
	  `Intl.Collator` with `numeric` and `sensitivity: base`), and an empty value last in either direction.
	→ GOTCHA: Obsidian's comparison of DIFFERENT kinds is not an order: a true/false against anything goes by
	  truth (true equals 5 and equals "abc"), a number against a text as text (5 before "abc"). A browser's sort
	  copes; Java's TimSort may throw on it ("Comparison method violates its general contract") once a list
	  holds 32 or more, which would break the widgets and the reminder planner. So kinds rank first here, true/false
	  before numbers before texts, which matches Obsidian whenever a property holds one kind, and keeps
	  its "false first" against everything else. One more difference: Obsidian puts a note WITHOUT the value
	  among the falses of a true/false property (a missing checkbox reads as false); here it is last like any
	  other empty value, as an order can't have it both ways.
	→ A note property is read from the note itself; a file property or formula through Bases. The phone has
	  no Bases: the path answers the file properties it says (`fileValue`), and a formula is the server's
	  answer in the note's properties as it sent it, a number as a number (`answeredSortValue`); from a server
	  before 0.1.36 it has none, so a Sort by it sorts nothing there.
	→ With no Sort, Obsidian orders by `file.name`, so a Limit keeps the first notes by name; the calendar
	  then keeps its own order for entries at the same moment (by title).
*/

import { prop } from '../event'
import { notePropertyOf } from './pattern'

/** One key of a view's Sort: a Bases property id (`note.Priority`, `file.name`, `formula.age`) and its direction. */
export interface SortKey {
	property: string
	direction: 'ASC' | 'DESC'
}

/** A value as the Sort compares it: a number, a true/false, a text, or null for none (sorted last). */
export type SortValue = number | boolean | string | null

/** An entry's place in its view's Sort: the keys it was read with, and its value of each, in the keys' order. */
export interface EntrySort {
	keys: readonly SortKey[]
	values: readonly SortValue[]
}

/** The order Obsidian uses when a view has no Sort (app.js: `file.name` ascending). */
export const NAME_SORT: readonly SortKey[] = [{ property: 'file.name', direction: 'ASC' }]

/**
 * @description A property id as Obsidian stores it (app.js `nl`): an id without a known prefix is a note
 * property (`Priority` → `note.Priority`), and a bare `file` is `file.file`.
 */
export function propertyId(id: string): string {
	if (id.startsWith('note.') || id.startsWith('formula.') || id.startsWith('file.')) return id
	return id === 'file' ? 'file.file' : `note.${id}`
}

/**
 * @description A view's Sort from its saved `sort:` list, as Obsidian reads it: each item's `property` (or an old
 * file's `column`) with a `direction` of exactly `ASC` or `DESC`; any other item is left out, as Obsidian leaves it out.
 * @param value - the view's `sort` option (Bases' `config.get('sort')`, or the view's object's `sort`)
 * @example readSort([{ property: 'Priority', direction: 'DESC' }]) // [{ property: 'note.Priority', direction: 'DESC' }]
 */
export function readSort(value: unknown): SortKey[] {
	if (!Array.isArray(value)) return []
	const keys: SortKey[] = []
	for (const item of value) {
		if (!item || typeof item !== 'object') continue
		const saved = item as Record<string, unknown>
		// As Obsidian reads it: an old `column` wins over `property` when it says anything.
		const property = saved.column || saved.property
		const direction = saved.direction
		if (typeof property !== 'string' || !property || (direction !== 'ASC' && direction !== 'DESC')) continue
		keys.push({ property: propertyId(property), direction })
	}
	return keys
}

/**
 * @description A view's Limit as Obsidian reads it: a number above 0, else none.
 * @param value - the view's `limit` option
 * @returns the number of results kept, or null for all of them
 */
export function readLimit(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** A property's value as the Sort compares it; see `SortValue`. A list reads as its items joined, as Obsidian prints it. */
function sortValue(value: unknown): SortValue {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'boolean') return value
	if (typeof value === 'string') return value.trim() || null
	if (value instanceof Date) return value.toISOString().slice(0, 10)
	if (Array.isArray(value)) {
		const items = value.filter((item) => item !== null && item !== undefined && typeof item !== 'object').map((item) => String(item).trim()).filter(Boolean)
		return items.length ? items.join(', ') : null
	}
	return null
}

/**
 * @description A note's value of each Sort key: a note property from the note's own properties, a file
 * property or formula through Bases (`throughBases`).
 * @param keys - the view's Sort
 * @param properties - the note's properties as written
 * @param throughBases - Bases' value of a file property or formula: its text, or (the phone, `answeredSortValue`)
 *   a formula as the server sent it, so a number stays a number; null (or the text `null`) for none
 */
export function sortValuesOf(keys: readonly SortKey[], properties: Record<string, unknown>, throughBases: (id: string) => unknown): SortValue[] {
	return keys.map(({ property }) => {
		if (!/^(?:file|formula)\./i.test(property)) return sortValue(prop(properties, notePropertyOf(property) ?? property))
		const value = throughBases(property)
		return value === 'null' ? null : sortValue(value)
	})
}

/** Text compared as Obsidian compares it: capitals and accents ignored. */
const collator = new Intl.Collator(undefined, { sensitivity: 'base' })

/** A text split into runs of digits and runs of anything else (`Room 12b` → `Room `, `12`, `b`). */
const runsOf = (text: string): string[] => text.match(/[0-9]+|[^0-9]+/g) ?? []

/** Two runs of digits by their size, however long (`007` and `7` are equal). */
function compareDigits(a: string, b: string): number {
	const x = a.replace(/^0+/, '')
	const y = b.replace(/^0+/, '')
	if (x.length !== y.length) return x.length < y.length ? -1 : 1
	return x < y ? -1 : x > y ? 1 : 0
}

/**
 * @description Two texts in the order Obsidian sorts them: numbers in them by size (`Room 9` before `Room 10`),
 * the rest ignoring capitals and accents. Compared run by run (digits, then the rest), so the Kotlin port can
 * do exactly the same with Java's collator; a text that runs out first comes first.
 * @returns below 0, 0 or above 0
 */
export function naturalCompare(a: string, b: string): number {
	const x = runsOf(a)
	const y = runsOf(b)
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const digits = /^[0-9]/.test(x[i]) && /^[0-9]/.test(y[i])
		const order = digits ? compareDigits(x[i], y[i]) : collator.compare(x[i], y[i])
		if (order !== 0) return Math.sign(order)
	}
	return Math.sign(x.length - y.length)
}

/** A value's kind, for values of different kinds: true/false first, then numbers, then texts (see the section note). */
const kindOf = (value: Exclude<SortValue, null>): number => (typeof value === 'boolean' ? 0 : typeof value === 'number' ? 1 : 2)

/**
 * @description Two values neither of which is empty, ascending: by kind, then within a kind as Obsidian compares them
 * (app.js `applySort`). An order, so any sort can use it (see the section note).
 * @returns -1, 0 or 1
 */
export function compareValues(a: Exclude<SortValue, null>, b: Exclude<SortValue, null>): number {
	if (kindOf(a) !== kindOf(b)) return Math.sign(kindOf(a) - kindOf(b))
	if (typeof a === 'number' && typeof b === 'number') return Math.sign(a - b)
	if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
	return naturalCompare(String(a), String(b))
}

/**
 * @description Two notes' values in a Sort's order, key after key: an empty value after any other in either
 * direction, two empty values equal.
 * @param keys - the Sort, for each key's direction
 * @param a - the first note's values (`sortValuesOf`)
 * @param b - the second note's values
 * @returns -1, 0 or 1
 */
export function compareSorted(keys: readonly SortKey[], a: readonly SortValue[], b: readonly SortValue[]): number {
	for (let i = 0; i < keys.length; i++) {
		const x = a[i] ?? null
		const y = b[i] ?? null
		if (x === null && y === null) continue
		if (x === null) return 1
		if (y === null) return -1
		const order = compareValues(x, y)
		if (order !== 0) return keys[i].direction === 'DESC' ? -order : order
	}
	return 0
}

/** A Sort as one text, the same for the same keys in the same directions; empty for none. */
const specOf = (sort: EntrySort | undefined): string => (sort ? sort.keys.map((key) => `${key.property}\u0000${key.direction}`).join('\u0001') : '')

/**
 * @description The tie-break between two entries that start at the same moment: their view's Sort. Each entry is
 * placed by the view that reads it, so entries of two views with different Sorts (a brought-in calendar's) can't
 * be ordered by either: they are grouped by their Sort instead (those without one first), which keeps the order
 * the same however the list is sorted. 0 for two entries without a Sort: the caller's own order decides.
 * → GOTCHA: answering 0 for entries of different Sorts would let the caller's title order and two Sorts
 *   contradict each other (A before B by Sort, B before C by title, C before A by Sort), which a JVM sort can
 *   refuse with an exception; the widgets sort with this too (Views.kt).
 * @param a - the first entry's place (`ViewEntry.sort`); absent when its view has no Sort
 * @param b - the second entry's place
 * @returns -1, 0 or 1
 */
export function compareEntrySort(a: EntrySort | undefined, b: EntrySort | undefined): number {
	const x = specOf(a)
	const y = specOf(b)
	if (x !== y) return x < y ? -1 : 1
	return a && b ? compareSorted(a.keys, a.values, b.values) : 0
}

/**
 * @description The results a Limit keeps, as Obsidian keeps them: sorted by the view's Sort (by `file.name`
 * when it has none), then the first `limit`. Results the Sort finds equal keep their order.
 * @param items - the results, in the order they came
 * @param keys - the view's Sort; empty for none
 * @param limit - how many to keep
 * @param valuesOf - an item's values of the keys used (`sortValuesOf`)
 */
export function limitResults<T>(items: readonly T[], keys: readonly SortKey[], limit: number, valuesOf: (item: T, keys: readonly SortKey[]) => SortValue[]): T[] {
	const used = keys.length ? keys : NAME_SORT
	const valued = items.map((item) => ({ item, values: valuesOf(item, used) }))
	valued.sort((a, b) => compareSorted(used, a.values, b.values))
	return valued.slice(0, limit).map(({ item }) => item)
}
