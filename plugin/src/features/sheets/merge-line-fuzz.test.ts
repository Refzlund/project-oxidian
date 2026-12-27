import { describe, expect, test } from 'bun:test'
import { formatCell, type CellRange } from './address'
import { unwrapEmphasis } from './engine/input'
import { mergeSheets } from './merge'
import { emptySpreadsheet, type CellData, type Spreadsheet } from './model'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines, reorderRows } from './structure'

/*
	──────────────────────────────
	  The look-and-text combine against a line change on the other side
	──────────────────────────────
	A seeded fuzz of `mergeSheets`' combine (`withLookAndText`), which merges cells by address: after a line change on
	one side, the cell at an address there can be another record. Each seed builds a small grid, often sparse, whose
	inputs come from few typed texts in several looks, so records shifted past each other often share typed text or a
	look. Side L makes one line change: a row or column inserted, deleted or moved, the block sorted, or rows reordered
	within some columns (as a sort of a narrower block does). Side O restyles one cell (emphasis, sometimes with a fill
	or a percent) or retypes it. In the control arm L makes no line change and does the other half of a genuine pair on
	O's cell instead: a retype where O restyled, a restyle where O retyped. Both devices merge, each with itself as ours.
	In the two-axis arm L makes a row change and then a column change, so a record can reach a cell from neither its row
	nor its column; its grids are sparser, and O mostly aims at a cell alone in its
	row and column, the shape that needs.

	Oracle: wherever the merge combined a cell (its input is neither side's there: only `lookAndText` writes such an
	input), the record at that address on L's side is the base's record there. Records are known by identity: every base
	cell carries an id through L's line change (a cell's unknown keys travel with it), stripped before the merge. And
	every genuine pair (the control arm) combines, at both devices.
	→ NOTE: not graded: the merge's address keying where nothing is combined (a fill alone lands on a record shifted in),
	  which the merge has always done.
	→ NOTE: 3000 and 20000 seeds, a few seconds. SEEDS=start,count and TWO_AXIS_SEEDS=start,count run others.
*/

/**
 * @description A seeded random number generator (mulberry32).
 * @param seed - the seed
 * @returns a function giving the next number in [0, 1)
 */
function rng(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** The typed texts inputs are drawn from: few, so shifted records often share one. */
const texts = ['y', 'z', 'done']
/** The emphasis markers wrapped round them ('' for none). */
const looks = ['', '**', '*', '~~']
/** What was typed in an input, inside its emphasis. */
const typedOf = (input: string) => input.slice(unwrapEmphasis(input).start, unwrapEmphasis(input).end)
/** The emphasis an input opens with. */
const looksOf = (input: string) => input.slice(0, unwrapEmphasis(input).start)

/** One seed, judged. */
interface Outcome {
	/** L's line change, or `control` for a genuine pair. */
	kind: string
	/** Whether O found a cell to change (a grid can come out empty). */
	paired: boolean
	/** Cells the merge combined, counted at each device. */
	combined: number
	/** The combines on two different records, described: the oracle's failures. */
	wrong: string[]
}

/**
 * @description Runs one seed: builds the base, L's and O's versions, merges them at both devices and judges every
 * combined cell by identity.
 * @param seed - the seed
 * @param arm - one line change on L's side (and the control arm), or a row change then a column change
 * @returns what L did, and the judged combines
 */
function runSeed(seed: number, arm: 'one-axis' | 'two-axis' = 'one-axis'): Outcome {
	const random = rng(seed)
	const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1))
	const pick = <T>(list: readonly T[]) => list[int(0, list.length - 1)]

	const rows = int(3, 7)
	const cols = int(1, 4)
	// (The two-axis arm's shape needs a cell alone in its row and column, so its grids are sparser.)
	const density = pick(arm === 'one-axis' ? [0.35, 0.6, 0.9, 1] : [0.15, 0.25, 0.35, 0.6])
	const cells: CellData[] = []
	for (let row = 0; row < rows; row++)
		for (let col = 0; col < cols; col++) {
			if (random() > density) continue
			const look = pick(looks)
			cells.push({ sheet: 's1', cell: formatCell({ row, col }), input: `${look}${pick(texts)}${look}`, id: `r${row}c${col}` })
		}
	const tagged: Spreadsheet = { ...emptySpreadsheet(), cells }
	const strip = (s: Spreadsheet): Spreadsheet => ({ ...s, cells: s.cells.map(({ id: _id, ...rest }) => rest as CellData) })
	const base = strip(tagged)

	/**
	 * @description One line change on `from`, its draws in the order the one-axis arm has always made them.
	 * @returns the changed spreadsheet, and the change described
	 */
	const lineChange = (from: Spreadsheet, axis: 'row' | 'col', kind: 'insert' | 'delete' | 'move' | 'sort' | 'reorder'): { sheet: Spreadsheet; line: string } => {
		const lines = axis === 'row' ? rows : cols
		if (kind === 'insert' || kind === 'delete') {
			const at = int(0, lines - 1)
			return { sheet: (kind === 'insert' ? insertLines : deleteLines)(from, 's1', axis, at, 1), line: `${kind} ${axis} ${at}` }
		}
		if (kind === 'move') {
			const at = int(0, lines - 1)
			const to = int(0, lines - 1)
			return { sheet: moveLines(from, 's1', axis, at, 1, to), line: `move ${axis} ${at} to ${to}` }
		}
		if (kind === 'sort') {
			const range: CellRange = { start: { row: 0, col: 0 }, end: { row: rows - 1, col: cols - 1 } }
			const by = int(0, cols - 1)
			const valueAt = (row: number, col: number) => typedOf(from.cells.find((cell) => cell.cell === formatCell({ row, col }))?.input ?? '')
			return { sheet: sortRange(from, 's1', range, [{ col: by, descending: random() < 0.5 }], false, valueAt), line: `sort by col ${by}` }
		}
		const order = Array.from({ length: rows }, (_, i) => i).sort(() => random() - 0.5)
		const first = int(0, cols - 1)
		const last = int(first, cols - 1)
		return { sheet: reorderRows(from, 's1', 0, [first, last], order), line: `reorder rows ${order.join('')} in cols ${first}..${last}` }
	}

	let kind: string
	let line: string
	let lineTagged = tagged
	if (arm === 'one-axis') {
		const axis = pick(['row', 'col'] as const)
		const drawn = pick(['insert', 'delete', 'move', 'sort', 'reorder', 'control'] as const)
		kind = drawn
		line = drawn
		if (drawn !== 'control') ({ sheet: lineTagged, line } = lineChange(tagged, axis, drawn))
	} else {
		// A row change and a column change on L's side: a record can reach a cell from neither its row nor its column.
		const byRows = lineChange(tagged, 'row', pick(['insert', 'delete', 'move', 'sort', 'reorder'] as const))
		const byCols = lineChange(byRows.sheet, 'col', pick(['insert', 'delete', 'move'] as const))
		kind = 'two-axis'
		line = `${byRows.line}, then ${byCols.line}`
		lineTagged = byCols.sheet
	}
	const ids = lineTagged.cells.map((cell) => cell.id)
	if (ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length) throw new Error(`seed ${seed}: ids lost or doubled by ${line}`)
	const idAt = new Map(lineTagged.cells.map((cell) => [cell.cell, cell.id as string]))
	const baseIdAt = new Map(tagged.cells.map((cell) => [cell.cell, cell.id as string]))
	let lined = strip(lineTagged)

	const targets = base.cells.filter((cell) => cell.input)
	if (!targets.length) return { kind, paired: false, combined: 0, wrong: [] }
	// (The two-axis arm aims O, most times, at a cell alone in its row and column, where no neighbour can show a shift.)
	const placeOf = (cell: CellData) => cell.cell.match(/^([A-Z]+)(\d+)$/)!.slice(1)
	const alone = targets.filter((cell) => !base.cells.some((other) => other !== cell && (placeOf(other)[0] === placeOf(cell)[0] || placeOf(other)[1] === placeOf(cell)[1])))
	const target = arm === 'two-axis' && alone.length && random() < 0.8 ? pick(alone) : pick(targets)
	const was = target.input!
	const change: Partial<CellData> = {}
	if (random() < 0.45) {
		const look = pick(looks.filter((one) => one !== looksOf(was)))
		change.input = `${look}${typedOf(was)}${look}`
		const isFilled = random() < 0.2
		if (isFilled) change.style = { fill: 'red' }
		else if (random() < 0.2) change.format = { kind: 'percent' }
	} else {
		const look = looksOf(was)
		change.input = `${look}${pick(texts.filter((one) => one !== typedOf(was)))}${look}`
	}
	if (kind === 'control') {
		const restyled = typedOf(change.input) === typedOf(was)
		const look = restyled ? looksOf(was) : pick(looks.filter((one) => one !== looksOf(was)))
		const typed = restyled ? pick(texts.filter((one) => one !== typedOf(was))) : typedOf(was)
		lined = { ...base, cells: base.cells.map((cell) => (cell.cell === target.cell ? { ...cell, input: `${look}${typed}${look}` } : cell)) }
	}
	const other: Spreadsheet = { ...base, cells: base.cells.map((cell) => (cell.cell === target.cell ? { ...cell, ...change } : cell)) }

	let combined = 0
	const wrong: string[] = []
	for (const [ours, theirs, at] of [
		[lined, other, 'L'],
		[other, lined, 'O']
	] as const) {
		const merged = mergeSheets(base, ours, theirs)
		for (const cell of merged.spreadsheet.cells) {
			const mine = ours.cells.find((one) => one.cell === cell.cell)?.input
			const them = theirs.cells.find((one) => one.cell === cell.cell)?.input
			if (cell.input === undefined || cell.input === mine || cell.input === them) continue
			combined++
			if (baseIdAt.get(cell.cell) !== idAt.get(cell.cell))
				wrong.push(`seed ${seed} at ${at}: ${line}; O ${target.cell} ${JSON.stringify(was)} -> ${JSON.stringify(change)}; combined ${cell.cell} ${JSON.stringify(cell.input)} on ${idAt.get(cell.cell)}, the base's ${baseIdAt.get(cell.cell)}; conflicts ${JSON.stringify(merged.conflicts)}`)
		}
	}
	return { kind, paired: true, combined, wrong }
}

describe('the look-and-text combine against a line change on the other side', () => {
	test('over 3000 seeds, no cell is combined on two records, and every genuine pair is combined at both devices', () => {
		const [start, count] = (process.env.SEEDS ?? '0,3000').split(',').map(Number)
		const outcomes = Array.from({ length: count }, (_, i) => runSeed(start + i))
		const pairs = outcomes.filter((outcome) => outcome.kind === 'control' && outcome.paired)
		const lineChanges = outcomes.filter((outcome) => outcome.kind !== 'control')

		// (Premise: the fuzz reaches both arms, and the merge meets every kind of line change.)
		expect(pairs.length).toBeGreaterThan(count / 10)
		expect(new Set(lineChanges.map((outcome) => outcome.kind))).toEqual(new Set(['insert', 'delete', 'move', 'sort', 'reorder']))
		expect(outcomes.flatMap((outcome) => outcome.wrong)).toEqual([])
		const unpaired = pairs.filter((outcome) => outcome.combined !== 2)
		expect(unpaired.map((outcome) => outcome.combined)).toEqual([])
	})

	// (20000 seeds: the shape is rare, and shows nothing along the cell's own row or column.)
	test('over 20000 seeds of a row change and a column change on one side, no cell is combined on two records', () => {
		const [start, count] = (process.env.TWO_AXIS_SEEDS ?? '0,20000').split(',').map(Number)
		const outcomes = Array.from({ length: count }, (_, i) => runSeed(start + i, 'two-axis'))
		const wrong = outcomes.flatMap((outcome) => outcome.wrong)
		expect(wrong).toEqual([])
	})
})
