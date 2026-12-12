/*
	The strongest check on incremental recalculation: after every `setInput`, every value must equal
	what a fresh `load` of the same inputs gives, and the returned change set must name exactly the
	cells whose value changed. Random edits (seeded, so failures reproduce) over formulas that mix
	references, ranges, whole columns, spills, named cells, other sheets, OFFSET/INDIRECT (whose
	targets move with the cells they read) and cycles.

	→ NOTE: two cases depend on calculation order, as in Sheets, so a fresh load may legitimately
	  differ, and the generator avoids only those: spills crossing each other (spills here are
	  vertical only), and a cycle that exists only for some spill SIZES (sizes come from column F,
	  which only ever holds numbers). Spilling formulas still read any cell, so spills do take
	  part in cycles.
*/

import { expect, test } from 'bun:test'
import { formatCell } from '../address'
import type { CellValue } from '../model'
import { sameValue } from './values'
import { Workbook } from './workbook'
import { spreadsheetWith } from './workbook-fixture'

/** A small deterministic random generator (mulberry32). */
function random(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
	}
}

const sheets = ['s1', 's2']
const rows = 8
const cols = 5

/** Random inputs: literals, blanks and formulas of every kind the engine tracks. */
function randomInput(next: () => number): string | undefined {
	const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)]
	const cell = () => formatCell({ row: Math.floor(next() * rows), col: Math.floor(next() * cols) })
	const column = () => 'ABCDE'[Math.floor(next() * cols)]
	const range = () => {
		const a = cell()
		const b = cell()
		return `${a}:${b}`
	}
	const kinds: (() => string | undefined)[] = [
		() => undefined,
		() => String(Math.floor(next() * 6)),
		() => 'x',
		// Typed maths, read as the cell's own calculation (`typedValue`).
		() => `$\\frac{${Math.floor(next() * 6)}}{2}$`,
		() => `=${cell()}+${cell()}`,
		() => `=SUM(${range()})`,
		() => `=SUM(${column()}:${column()})`,
		() => `=COUNTBLANK(${column()}:${column()})`,
		// Sized from column F, but reading any cell, so a spill can be part of a cycle.
		() => `=SEQUENCE(MAX(1,MIN(4,F${1 + Math.floor(next() * rows)})))+0*${cell()}`,
		() => `=SEQUENCE(3)+${cell()}`,
		() => `=IF(${cell()}>2,${cell()},${cell()})`,
		// One column, so INDEX gives one value: a row result would spill sideways across the vertical spills.
		() => {
			const letter = column()
			return `=INDEX(${letter}:${letter},${1 + Math.floor(next() * rows)})`
		},
		() => `$${pick(['v', 'w'])} =${cell()}*2`,
		() => `=$${pick(['v', 'w'])}+1`,
		() => `='Sheet 2'!${cell()}+1`,
		() => `=ROWS(${cell()}:${cell()})+COUNT(${column()}:${column()})`,
		// An address as text, for INDIRECT to follow: editing it moves the reference.
		() => cell(),
		() => `=INDIRECT(${cell()})`,
		// A named cell reading through INDIRECT, and a reader that hides its errors: together they reach a
		// named cell that loses its name while keeping an old target (a past bug).
		() => `$${pick(['v', 'w'])} =INDIRECT(${cell()})`,
		() => `=IFERROR(${cell()},0)+1`,
		() => `=INDIRECT("'Sheet 2'!"&${cell()})*2`,
		() => `=SUM(OFFSET(${cell()},${cell()},${cell()},2,1))`,
		// A fixed size, so a cycle through it never depends on its spill's size.
		() => `=OFFSET(${cell()},${cell()},0,2)`,
		() => `=SUM(${cell()}:OFFSET(${cell()},1,${cell()}))`
	]
	return pick(kinds)()
}

/** Every value of the area the random edits and their spills can reach, by "sheet!A1". */
function snapshot(book: Workbook): Map<string, CellValue> {
	const values = new Map<string, CellValue>()
	for (const sheet of sheets) {
		for (let row = 0; row < rows + 4; row++) {
			for (let col = 0; col < cols + 1; col++) values.set(`${sheet}!${formatCell({ row, col })}`, book.value(sheet, row, col))
		}
	}
	return values
}

/** The keys whose values differ between two snapshots. */
function differences(before: Map<string, CellValue>, after: Map<string, CellValue>): string[] {
	return [...before.keys()].filter((key) => !sameValue(before.get(key) as CellValue, after.get(key) as CellValue)).sort()
}

// DIFFERENTIAL_SEEDS=1000 bun test … for a longer soak.
const seeds = Number(process.env.DIFFERENTIAL_SEEDS ?? 40)

test('incremental recalculation always matches a fresh load, and reports exactly the changed cells', () => {
	for (let seed = 1; seed <= seeds; seed++) {
		const next = random(seed)
		const inputs: Record<string, string> = {}
		const book = new Workbook(spreadsheetWith({}, ['Sheet 2']))
		for (let step = 0; step < 60; step++) {
			const sheet = sheets[Math.floor(next() * sheets.length)]
			const sizeEdit = next() < 0.15
			const address = formatCell({ row: Math.floor(next() * rows), col: sizeEdit ? cols : Math.floor(next() * cols) })
			const input = sizeEdit ? String(Math.floor(next() * 6)) : randomInput(next)
			const key = `${sheet === 's1' ? 'Sheet 1' : "'Sheet 2'"}!${address}`
			if (input === undefined) delete inputs[key]
			else inputs[key] = input

			const before = snapshot(book)
			const changed = [...book.setInput(sheet, address, input)].sort()
			const after = snapshot(book)
			const fresh = snapshot(new Workbook(spreadsheetWith(inputs, ['Sheet 2'])))

			const context = `seed ${seed}, step ${step}: ${sheet}!${address} = ${JSON.stringify(input)}`
			expect(differences(after, fresh), context).toEqual([])
			expect(changed, context).toEqual(differences(before, after))
		}
	}
}, seeds * 100 + 5_000)
