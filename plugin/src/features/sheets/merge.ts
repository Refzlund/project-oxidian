import { withLookAndText } from './look-and-text'
import type { CellData, NamedRangeData, SheetChartData, SheetData, SheetHeader, Spreadsheet } from './model'

/**
 * Three-way merge of two edited copies of a spreadsheet against the version both started from, key by
 * key and field by field, as `drawings/merge.ts` does for drawings. Sync and the sheet view use it
 * instead of merging the block's text letter by letter, which could join two edits of one number
 * (`"input":"40"` and `"input":"25"`) into a wrong but valid `"input":"4025"`.
 *
 * Keys: sheets by id; cells by sheet + address; named ranges by name (case-insensitively); charts by
 * id. Within a record each field merges on its own, and some fields one level deeper, key by key: a
 * cell's `style` and `format`, a sheet's column widths (`cols`), row heights (`rows`) and filter (its
 * range, and each column's filter), and each top-level key of a chart's `definition`. A chart's
 * `anchor` (where it sits and how big it is) is one
 * field. A cell's `comments` is a list merged entry by entry, keyed by thread id, by the same rules as
 * records, so two people placing threads on one cell at once both keep theirs; an emptied list is dropped. A
 * cell's `format` merged key by key that would be left without its `kind` takes whole the side that has one
 * (`withWholeFormats`).
 *
 * - Changed on one side only: that side's version.
 * - Changed on both: each field takes the side that changed it. A field both sides changed differently
 *   takes `ours` and the record is reported in `conflicts`, so nothing changes without anyone being told.
 *   Except a cell's `input` where one side only made the cell bold (or another emphasis) and the other only typed
 *   something else in it: both are kept, and nothing is reported (`look-and-text.ts`).
 * - Deleted on one side and unchanged on the other: deleted.
 * - Deleted on one side and changed on the other: kept, as changed (the change wins), and reported.
 * - Added on either side: kept; added on both, merged field by field.
 * - A sheet deleted on one side comes back when the other side changed a cell or chart on it, so no
 *   cell is left without its sheet. Two sheets ending up with one name get the second renamed
 *   (`Budget (2)`), since names must be unique.
 * - Broken lines: those of both sides, minus any that one side removed and the other kept unchanged.
 */
export interface SheetMergeResult {
	spreadsheet: Spreadsheet
	/** What couldn't be merged without choosing: `sheet s1`, `cell s1!B3`, `name Total`, `chart c1`. */
	conflicts: string[]
}

/** A plain JSON object. */
type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** JSON with object keys sorted, so `{a,b}` and `{b,a}` compare equal. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
	)
}

/** Whether two values are the same data, whatever the order of their keys. */
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)

/** The result of merging one value or record: the merged value, and whether a change was dropped. */
interface Merged<T> {
	value: T
	conflict: boolean
}

/** One field: the side that changed it, or `ours` when both changed it differently. */
function pick(base: unknown, ours: unknown, theirs: unknown): Merged<unknown> {
	if (same(ours, theirs)) return { value: ours, conflict: false }
	if (same(ours, base)) return { value: theirs, conflict: false }
	if (same(theirs, base)) return { value: ours, conflict: false }
	return { value: ours, conflict: true }
}

/** Whether a value is a list of records whose `key` field is a string, such as a cell's `comments`. */
const isKeyedList = (value: unknown, key: string): value is Json[] =>
	Array.isArray(value) && value.every((entry) => isRecord(entry) && typeof entry[key] === 'string')

/**
 * A record merged field by field. Fields named in `nested` merge one level deeper, key by key, when
 * they are objects; a nested object left empty by the merge is dropped unless both sides still have it.
 * A dotted name (`filter.columns`) goes one level further inside a field that is itself nested.
 * Fields named in `keyed` are lists of records merged entry by entry (`mergeKeyed`), each keyed by the
 * field the map names; a list left empty is dropped. A list that isn't such records merges as one value.
 */
function mergeFields(
	base: Json,
	ours: Json,
	theirs: Json,
	nested: ReadonlySet<string> = new Set(),
	keyed: ReadonlyMap<string, string> = new Map()
): Merged<Json> {
	const out: Json = {}
	let conflict = false
	const keys = new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)])
	for (const key of keys) {
		const b = base[key]
		const o = ours[key]
		const t = theirs[key]
		const entryKey = keyed.get(key)
		if (entryKey && [b, o, t].every((v) => v === undefined || isKeyedList(v, entryKey))) {
			const lists = [b, o, t].map((v) => (v ?? []) as Json[])
			const entryConflicts: string[] = []
			const merged = mergeKeyed(lists[0], lists[1], lists[2], (entry) => entry[entryKey] as string, () => key, noNested, entryConflicts)
			conflict ||= entryConflicts.length > 0
			if (merged.length) out[key] = merged
			continue
		}
		// (What one side alone added is taken as it is, its empty parts too: merged key by key with nothing, a filter just made
		// lost its `columns`, empty until a choice is made, as anything else arrived.)
		const added = b === undefined && (o === undefined || t === undefined)
		const deeper = !added && nested.has(key) && [b, o, t].every((v) => v === undefined || isRecord(v)) && (isRecord(o) || isRecord(t))
		if (deeper) {
			const prefix = `${key}.`
			const inside = new Set([...nested].filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length)))
			const inner = mergeFields((b as Json) ?? {}, (o as Json) ?? {}, (t as Json) ?? {}, inside)
			conflict ||= inner.conflict
			if (Object.keys(inner.value).length || (isRecord(o) && isRecord(t))) out[key] = inner.value
			continue
		}
		const field = pick(b, o, t)
		conflict ||= field.conflict
		if (field.value !== undefined) out[key] = field.value
	}
	return { value: out, conflict }
}

/**
 * Records merged by key (see the rules above). The result keeps `ours`' order, with records only
 * `theirs` has after them in their order.
 *
 * @param label - How a record is named in `conflicts`.
 */
function mergeKeyed<T extends object>(
	base: readonly T[],
	ours: readonly T[],
	theirs: readonly T[],
	keyOf: (record: T) => string,
	label: (record: T) => string,
	nested: ReadonlySet<string>,
	conflicts: string[],
	keyed: ReadonlyMap<string, string> = new Map()
): T[] {
	const byKey = (records: readonly T[]) => {
		const map = new Map<string, Json>()
		for (const record of records) if (!map.has(keyOf(record))) map.set(keyOf(record), record as Json)
		return map
	}
	const b = byKey(base)
	const o = byKey(ours)
	const t = byKey(theirs)
	const keys = [...o.keys(), ...[...t.keys()].filter((key) => !o.has(key))]

	const out: T[] = []
	for (const key of keys) {
		const bv = b.get(key)
		const ov = o.get(key)
		const tv = t.get(key)
		if (ov && tv) {
			const merged = mergeFields(bv ?? {}, ov, tv, nested, keyed)
			if (merged.conflict) conflicts.push(label(merged.value as T))
			out.push(merged.value as T)
			continue
		}
		const kept = (ov ?? tv)!
		// Added on one side.
		if (!bv) {
			out.push(kept as T)
			continue
		}
		// Deleted on the other side, untouched on this one.
		if (same(kept, bv)) continue
		// Deleted on the other side, changed on this one: the change wins.
		out.push(kept as T)
		conflicts.push(label(kept as T))
	}
	return out
}

/**
 * Fields merged key by key, per kind of record. A sheet's filter merges its range and each column's
 * filter on their own, so two people filtering different columns both keep theirs.
 */
const sheetNested = new Set(['cols', 'rows', 'filter', 'filter.columns'])
const cellNested = new Set(['style', 'format'])
/** A cell's `comments`, merged per thread. */
const cellKeyed = new Map([['comments', 'thread']])
const chartNested = new Set(['definition'])
const noNested = new Set<string>()

/** Merges three versions of a spreadsheet; see `SheetMergeResult` for the rules. */
export function mergeSheets(base: Spreadsheet, ours: Spreadsheet, theirs: Spreadsheet): SheetMergeResult {
	const conflicts: string[] = []

	const sides = withLookAndText(base.cells, ours.cells, theirs.cells)
	const cells = withWholeFormats(mergeKeyed<CellData>(base.cells, sides.ours, sides.theirs, (c) => `${c.sheet}!${c.cell}`, (c) => `cell ${c.sheet}!${c.cell}`, cellNested, conflicts, cellKeyed), ours.cells, theirs.cells)
	const charts = mergeKeyed<SheetChartData>(base.charts, ours.charts, theirs.charts, (c) => c.chart, (c) => `chart ${c.chart}`, chartNested, conflicts)
	const names = mergeKeyed<NamedRangeData>(base.names, ours.names, theirs.names, (n) => n.name.toLowerCase(), (n) => `name ${n.name}`, noNested, conflicts)
	let sheets = mergeKeyed<SheetData>(base.sheets, ours.sheets, theirs.sheets, (s) => s.sheet, (s) => `sheet ${s.sheet}`, sheetNested, conflicts)

	sheets = sheets.map(withWholeFilter)
	sheets = restoreUsedSheets(sheets, [...cells, ...charts], [ours, theirs, base], conflicts)
	// Each side always has a sheet, but both could delete the other's only one.
	if (!sheets.length) sheets = [...ours.sheets]
	sheets = uniqueNames([...sheets].sort((a, b) => a.order - b.order), conflicts)

	const header = mergeFields(base.header, ours.header, theirs.header).value as SheetHeader
	return {
		spreadsheet: { header, sheets, cells, names, charts, broken: mergeBroken(base.broken, ours.broken, theirs.broken) },
		conflicts
	}
}

/**
 * A sheet whose merged filter lost its range (one side removed the filter while the other changed a
 * column of it) without it: the removal wins, since a filter needs its range.
 */
function withWholeFilter(sheet: SheetData): SheetData {
	if (!sheet.filter || typeof sheet.filter.range === 'string') return sheet
	const next = { ...sheet }
	delete next.filter
	return next
}

/**
 * @description Each merged cell whose number format lost its `kind` (one side took the format away while the other
 * changed a setting of it), with the format of the one side that has a kind, whole: the settings
 * (decimals, currency, grouping, a custom code) mean nothing without it, and a format with none showed a typed `50%`
 * as 0.5 and a date as its serial (review 1-noop's F1; coordinator: F1 (d)).
 * → KEY: never by which side is ours. Each device merges with itself as ours, so a choice by side would leave the two
 *   devices with different cells, each as sure as the other.
 * → NOTE: unlike `withWholeFilter`, the change wins over the removal, as the coordinator ruled. The side that took the
 *   format away isn't told: `conflicts` means "kept this device's version" (`view.ts`), which this choice isn't.
 * @param cells - the merged cells
 * @param ours - this device's version's cells
 * @param theirs - the other version's cells
 * @returns the cells, those whose format had no kind with one (a cell neither side gives a kind to is left as it is)
 */
function withWholeFormats(cells: CellData[], ours: readonly CellData[], theirs: readonly CellData[]): CellData[] {
	if (!cells.some((cell) => cell.format && !cell.format.kind)) return cells
	const keyOf = (cell: CellData) => `${cell.sheet}!${cell.cell}`
	const sides = [ours, theirs].map((side) => new Map(side.map((cell) => [keyOf(cell), cell.format])))
	return cells.map((cell) => {
		if (!cell.format || cell.format.kind) return cell
		const kinded = sides.map((side) => side.get(keyOf(cell))).filter((format) => !!format?.kind)
		return kinded.length === 1 ? { ...cell, format: { ...kinded[0]! } } : cell
	})
}

/**
 * Brings back any sheet a merged cell or chart is on but the merge deleted, from the first version
 * that has it (ours, theirs, base), and reports it.
 */
function restoreUsedSheets(sheets: SheetData[], onSheets: readonly { sheet: string }[], versions: readonly Spreadsheet[], conflicts: string[]): SheetData[] {
	const present = new Set(sheets.map((s) => s.sheet))
	const out = [...sheets]
	for (const { sheet } of onSheets) {
		if (present.has(sheet)) continue
		const found = versions.map((v) => v.sheets.find((s) => s.sheet === sheet)).find((s) => s !== undefined)
		if (!found) continue
		present.add(sheet)
		out.push(found)
		conflicts.push(`sheet ${sheet}`)
	}
	return out
}

/** Renames sheets whose name another sheet earlier in the list already has (case-insensitively): `Budget (2)`. */
function uniqueNames(sheets: SheetData[], conflicts: string[]): SheetData[] {
	const taken = new Set<string>()
	return sheets.map((sheet) => {
		let name = sheet.name
		for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${sheet.name} (${n})`
		taken.add(name.toLowerCase())
		if (name === sheet.name) return sheet
		conflicts.push(`sheet ${sheet.sheet}`)
		return { ...sheet, name }
	})
}

/** Broken lines of both sides, except a line one side removed while the other kept it as it was in `base`. */
function mergeBroken(base: readonly string[], ours: readonly string[], theirs: readonly string[]): string[] {
	const inBase = new Set(base)
	const inOurs = new Set(ours)
	const inTheirs = new Set(theirs)
	return [
		...ours.filter((line) => !(inBase.has(line) && !inTheirs.has(line))),
		...theirs.filter((line) => !inOurs.has(line) && !inBase.has(line))
	]
}
