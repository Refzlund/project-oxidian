import { describe, expect, test } from 'bun:test'
import { cellCss, effectiveFormat, errorReason, fillHandleRect, hasMarkdown, holdsMaths, horizontalAlign, indexBorders, insetRect, outlineInsets, shownAsMarkdown, shownText } from './display'
import { valueOf, workbookWith } from './engine/workbook-fixture'
import { Axis, gridExtent } from './layout'
import type { CellData } from './model'
import { selectionStats, statusText } from './stats'

describe('number formats a cell shows', () => {
	const cells: Record<string, CellData> = {
		'0,0': { sheet: 's1', cell: 'A1', input: '12%' },
		'0,1': { sheet: 's1', cell: 'B1', input: '=A1*2' },
		'0,2': { sheet: 's1', cell: 'C1', input: '=TODAY()' },
		'0,3': { sheet: 's1', cell: 'D1', input: '=SUM(A1:A3)' },
		'0,4': { sheet: 's1', cell: 'E1', input: '=LEN(A1)' },
		'0,5': { sheet: 's1', cell: 'F1', input: '5', format: { kind: 'currency', currency: 'EUR' } }
	}
	const cellOf = (row: number, col: number) => cells[`${row},${col}`]

	test('its own, what typing implies, what a formula implies', () => {
		expect(effectiveFormat(cells['0,5'], cellOf)?.kind).toBe('currency')
		expect(effectiveFormat(cells['0,0'], cellOf)?.kind).toBe('percent')
		expect(effectiveFormat(cells['0,1'], cellOf)?.kind).toBe('percent')
		expect(effectiveFormat(cells['0,2'], cellOf)?.kind).toBe('date')
		expect(effectiveFormat(cells['0,3'], cellOf)?.kind).toBe('percent')
		expect(effectiveFormat(cells['0,4'], cellOf)).toBeUndefined()
	})
})

describe('alignment, errors, Markdown and looks', () => {
	test('numbers right, booleans centred, text left, unless the cell says otherwise', () => {
		expect(horizontalAlign(undefined, 3)).toBe('right')
		expect(horizontalAlign(undefined, true)).toBe('center')
		expect(horizontalAlign(undefined, 'x')).toBe('left')
		expect(horizontalAlign({ align: 'center' }, 3)).toBe('center')
	})

	test('errors carry their reason for hovering', () => {
		expect(errorReason({ error: '#DIV/0!', message: 'Division by zero' })).toBe('#DIV/0!: Division by zero')
		expect(errorReason(3)).toBeNull()
	})

	test('only text with Markdown in it is rendered as Markdown', () => {
		expect(hasMarkdown('[[Note]]')).toBe(true)
		expect(hasMarkdown('**bold**')).toBe(true)
		expect(hasMarkdown('see #tag')).toBe(true)
		expect(hasMarkdown('{{Budget:A1}}')).toBe(true)
		expect(hasMarkdown('Plain words, 3 # items')).toBe(false)
	})

	test('text kept as text by a leading quote shows as written, its value without the quote', () => {
		// (What the cell shows is its value: the input with the quote left out.)
		const shown = (input: string) => {
			const value = valueOf(workbookWith({ A1: input }), 'A1')
			return { value, markdown: shownAsMarkdown(input, String(value)) }
		}
		expect(shown("'__init__")).toEqual({ value: '__init__', markdown: false })
		expect(shown("'**x**")).toEqual({ value: '**x**', markdown: false })
		expect(shown("'[[Note]]")).toEqual({ value: '[[Note]]', markdown: false })
		// (Emphasis round the whole input still draws: the quote inside it keeps the text plain.)
		expect(shown("**'__init__**")).toEqual({ value: '__init__', markdown: false })
		// (Without the quote: `__…__` round the whole input is bold round `init`; a link inside renders.)
		expect(shown('__init__')).toEqual({ value: 'init', markdown: false })
		expect(shown('see [[Note]]')).toEqual({ value: 'see [[Note]]', markdown: true })
		expect(shown('a *b* c')).toEqual({ value: 'a *b* c', markdown: true })
	})

	test('maths, as Obsidian reads it in a note, is drawn too (by Markdown); prices are not maths', () => {
		const shown = (input: string) => {
			const value = valueOf(workbookWith({ A1: input }), 'A1')
			return { value, markdown: shownAsMarkdown(input, shownText(input, value, undefined).text) }
		}
		expect(shown('$x^2$')).toEqual({ value: '$x^2$', markdown: true })
		expect(shown('area $\\pi r^2$ here')).toEqual({ value: 'area $\\pi r^2$ here', markdown: true })
		// Typed maths is the number it works out to, and is still drawn as maths.
		expect(shown('$$\\frac{1}{2}$$')).toEqual({ value: 0.5, markdown: true })
		expect(shown('$\\frac{1}{2}$')).toEqual({ value: 0.5, markdown: true })
		// A price is a number; prices in a sentence aren't maths: a `$` before a space or a digit doesn't close.
		expect(shown('$5')).toEqual({ value: 5, markdown: false })
		expect(shown('from $5 to $6')).toEqual({ value: 'from $5 to $6', markdown: false })
		expect(shown('costs $5 or $ 6$')).toEqual({ value: 'costs $5 or $ 6$', markdown: false })
		// Kept as text by its quote, and code, as in a note.
		expect(shown("'$x^2$")).toEqual({ value: '$x^2$', markdown: false })
		expect(holdsMaths('`$x$`')).toBe(false)
		expect(holdsMaths('\\$x$')).toBe(false)
	})

	test('styles become CSS with theme colours; fills are tints', () => {
		expect(cellCss({ bold: true, underline: true, strike: true, color: 'red' })).toBe(
			'font-weight: var(--bold-weight, 700); text-decoration-line: underline line-through; color: var(--color-red)'
		)
		expect(cellCss({ fill: 'blue' })).toContain('color-mix(in srgb, var(--color-blue) 22%, transparent)')
		expect(cellCss({ border: { bottom: { style: 'thick', color: 'accent' } } })).toBe('border-bottom: 3px solid var(--interactive-accent)')
		expect(cellCss(undefined)).toBe('')
	})

	// Mutants killed: no text colour on a solid fill (the theme's light text on bright yellow in a dark theme);
	// one on a theme colour's tint or a faint fill; one over the cell's own colour; the short hex not read; a
	// see-through fill's text the same in both themes; the highlight's mark left off (or put on a cell whose
	// text colour is its own).
	test('a solid `#hex` fill gets black or white text, whichever reads on it; a tint, a faint fill and a cell’s own colour keep theirs', () => {
		expect(cellCss({ fill: '#facc15' })).toBe('color: #000000; --oxidian-fill-ink: 1; background-image: linear-gradient(#facc15, #facc15)')
		expect(cellCss({ fill: '#1e3a8a' })).toContain('color: #ffffff')
		// Orange at 60% is light over a white page and dark over a dark one: the theme decides.
		expect(cellCss({ fill: '#F80/60' })).toContain('color: color-mix(in srgb, #ffffff calc(var(--oxidian-dark, 0) * 100%), #000000)')
		expect(cellCss({ fill: '#1e3a8a/40' })).not.toContain('color:')
		expect(cellCss({ fill: 'blue' })).not.toContain('color:')
		expect(cellCss({ fill: '#1e3a8a', color: 'red' })).toBe('color: var(--color-red); background-image: linear-gradient(#1e3a8a, #1e3a8a)')
	})
})

describe('positions along an axis', () => {
	const axis = new Axis(6, (i) => (i === 2 ? 0 : i === 4 ? 50 : 20))

	test('starts, sizes and the total; hidden lines take no room', () => {
		expect([axis.start(0), axis.start(3), axis.end(4), axis.total]).toEqual([0, 40, 110, 130])
		expect(axis.size(2)).toBe(0)
	})

	test('the line at a position is never a hidden one', () => {
		expect(axis.indexAt(39)).toBe(1)
		expect(axis.indexAt(40)).toBe(3)
		expect(axis.indexAt(-5)).toBe(0)
		expect(axis.indexAt(1000)).toBe(5)
		expect(axis.linesIn(30, 70)).toEqual({ first: 1, last: 4 })
	})

	test('the grid reaches past the data', () => {
		expect(gridExtent({ rows: 10, cols: 3 })).toEqual({ rows: 1000, cols: 26 })
		expect(gridExtent({ rows: 5000, cols: 40 })).toEqual({ rows: 5100, cols: 45 })
	})
})

describe('the sum of a selection', () => {
	test('numbers only; nothing to show with fewer than two', () => {
		const stats = selectionStats([1, 2, 'x', null, true, { error: '#N/A' }, 3.5])
		expect(stats).toEqual({ sum: 6.5, average: 6.5 / 3, count: 3 })
		expect(statusText(stats, undefined, 'en-US')).toBe('Sum: 6.5   Average: 2.166666667   Count: 3')
		expect(statusText(selectionStats([4]), undefined, 'en-US')).toBeNull()
	})

	test('in the first number’s format', () => {
		expect(statusText(selectionStats([0.1, 0.2]), { kind: 'percent', decimals: 0 }, 'en-US')).toBe('Sum: 30%   Average: 15%   Count: 2')
	})
})

describe('outlines inside the borders', () => {
	// A border is drawn inside its cell's box and the selection frame lies over the cells: drawn on the
	// edge, the active cell's frame covered a border just placed, which looked uncoloured (white).
	const one = (at: { row: number; col: number }) => ({ start: at, end: at })
	const bordered = (cell: string, border: CellData['style']): CellData => ({ sheet: 's1', cell, style: border })

	test('the active cell sits inside its own borders, by each side’s width', () => {
		const cells = [bordered('B2', { border: { top: { style: 'thin', color: 'orange' }, right: { style: 'thick', color: 'orange' }, left: { style: 'medium' } } })]
		expect(outlineInsets(one({ row: 1, col: 1 }), indexBorders(cells), one)).toEqual({ top: 1, right: 3, bottom: 0, left: 2 })
	})

	test('a range moves in by the widest border on each edge; borders inside it and outside it don’t count', () => {
		const range = { start: { row: 0, col: 0 }, end: { row: 2, col: 2 } }
		const cells = [
			bordered('A1', { border: { top: { style: 'thin' }, bottom: { style: 'thick' } } }),
			bordered('B1', { border: { top: { style: 'medium' } } }),
			bordered('C3', { border: { right: { style: 'thin' } } }),
			bordered('E5', { border: { top: { style: 'thick' } } }),
			{ sheet: 's1', cell: 'B2', input: 'x' }
		]
		expect(outlineInsets(range, indexBorders(cells), one)).toEqual({ top: 2, right: 1, bottom: 0, left: 0 })
	})

	test('a merge’s borders lie on the merge’s edge', () => {
		const merge = { start: { row: 0, col: 0 }, end: { row: 1, col: 1 } }
		const cells = [bordered('A1', { border: { right: { style: 'thin' }, bottom: { style: 'thin' } } })]
		expect(outlineInsets(merge, indexBorders(cells), () => merge)).toEqual({ top: 0, right: 1, bottom: 1, left: 0 })
	})

	test('with 100k bordered cells, moving the selection reads no addresses again', () => {
		const cells: CellData[] = []
		for (let row = 1; row <= 1000; row++) for (let col = 1; col <= 100; col++) cells.push(bordered(`${String.fromCharCode(64 + (col % 26) + 1)}${row + col * 1000}`, { border: { top: { style: 'thin' } } }))
		const index = indexBorders(cells)
		const started = performance.now()
		for (let move = 0; move < 100; move++) outlineInsets(one({ row: 5000 + move, col: 3 }), index, one)
		expect(performance.now() - started).toBeLessThan(50)
	})

	test('looking only at the range’s rows finds what looking at every cell finds', () => {
		let seed = 11
		const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n
		const styles = ['thin', 'medium', 'thick'] as const
		const cells: CellData[] = []
		for (let i = 0; i < 400; i++) {
			const side = () => (random(2) ? { style: styles[random(3)] } : undefined)
			cells.push(bordered(`${String.fromCharCode(65 + random(12))}${1 + random(30)}`, { border: { top: side(), right: side(), bottom: side(), left: side() } }))
		}
		const merge = { start: { row: 4, col: 2 }, end: { row: 9, col: 5 } }
		const extentOf = (at: { row: number; col: number }) => (at.row === merge.start.row && at.col === merge.start.col ? merge : one(at))
		/** Every cell read, the way it was before the index. */
		const everyCell = (range: { start: { row: number; col: number }; end: { row: number; col: number } }) => {
			const insets = { top: 0, right: 0, bottom: 0, left: 0 }
			const widths: Record<string, number> = { thin: 1, medium: 2, thick: 3 }
			for (const cell of cells) {
				const at = { row: Number(cell.cell.slice(1)) - 1, col: cell.cell.charCodeAt(0) - 65 }
				if (at.row < range.start.row || at.row > range.end.row || at.col < range.start.col || at.col > range.end.col) continue
				const extent = extentOf(at)
				const border = cell.style!.border!
				const take = (side: 'top' | 'right' | 'bottom' | 'left', onEdge: boolean) => {
					const line = border[side]
					if (line && onEdge) insets[side] = Math.max(insets[side], widths[line.style])
				}
				take('top', extent.start.row === range.start.row)
				take('bottom', extent.end.row === range.end.row)
				take('left', extent.start.col === range.start.col)
				take('right', extent.end.col === range.end.col)
			}
			return insets
		}
		const index = indexBorders(cells)
		for (let i = 0; i < 300; i++) {
			const [r1, r2, c1, c2] = [random(32), random(32), random(14), random(14)]
			const range = i % 7 === 0 ? merge : { start: { row: Math.min(r1, r2), col: Math.min(c1, c2) }, end: { row: Math.max(r1, r2), col: Math.max(c1, c2) } }
			expect(outlineInsets(range, index, extentOf)).toEqual(everyCell(range))
		}
	})

	test('the fill handle sits on the corner of the frame, inside the borders like the frame', () => {
		const rect = { x: 100, y: 50, width: 80, height: 20 }
		const frame = insetRect(rect, { top: 0, right: 3, bottom: 3, left: 0 })
		expect(frame).toEqual({ x: 100, y: 50, width: 76, height: 16 })
		// Centred on the frame's bottom-right corner (3px either side of it), not the cell's.
		expect(fillHandleRect(frame)).toEqual({ x: 172, y: 62, width: 7, height: 7 })
	})
})
