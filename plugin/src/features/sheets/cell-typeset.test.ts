/*
	Typeset answers in cells: which values `typesetCell` draws as maths under each "Typeset answers" mode,
	that a number format wins, and, through a real `GridView` on a real `SheetSession` (compiled for bun as
	`editor-assist.test.ts` does), that the grid draws it by the Markdown path while the text the cell shows
	and copies (`session.shown`) is its value's own, as before. The same grid also shows a filled cell's text
	colour (`cellInk`).
*/

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { complex, dateValue, exact, interval, quantity } from '../math/value'
import { readExpression } from '../math/symbolic/read'
import { typesetCell } from './cell-typeset'
import { cellText } from './attachments'
import { shownText, type ShownText } from './display'
import { spreadsheetWith, valueOf, workbookWith } from './engine/workbook-fixture'
import type { GridView as Grid } from './grid-view.svelte'
import type { MarkdownCells } from './markdown-cells.svelte'
import { busyError, type CellValue, type NumberFormat, type Spreadsheet } from './model'
import type { RenderedMarkdown, SheetHost, SheetSession as Session } from './session.svelte'
import { sheetOptionsFrom } from './sheet-options'
import { sheetPdfPaste, withQuoteCell } from './pdf-parts'
import { setStyle } from './edit'
import { parseRange } from './address'

/** What a cell shows for a value with no format of its own: its text, not written. */
const plain = (value: CellValue): ShownText => shownText(undefined, value, undefined)

const third = exact(1n, 3n)

describe('which cell values are typeset', () => {
	test('When it reads better: an exact fraction, an interval, a unit with a power, an expression', () => {
		expect(typesetCell(third, plain(third), undefined, 'needed')).toBe('$\\frac{1}{3}$')
		expect(typesetCell(exact(-5n, 2n), plain(exact(-5n, 2n)), undefined, 'needed')).toBe('$-\\frac{5}{2}$')
		const range = interval(0, third, true, false)
		expect(typesetCell(range, plain(range), undefined, 'needed')).toBe('$\\left(0, \\frac{1}{3}\\right]$')
		const area = quantity(5, 'm^2')
		expect(typesetCell(area, plain(area), undefined, 'needed')).toBe('$5\\,\\mathrm{m}^{2}$')
		const square = readExpression('$x^2 + 1')!
		expect(typesetCell(square, plain(square), undefined, 'needed')).toBe('$x^{2} + 1$')
	})

	test('When it reads better: a whole exact number, a plain unit, a complex number, a date, numbers and text stay text', () => {
		for (const value of [exact(4n), quantity(5, 'm'), complex(3, 4), dateValue(46000, 'date'), 0.5, 1e30, 'x', true, null]) {
			expect(typesetCell(value, plain(value), undefined, 'needed')).toBeNull()
		}
	})

	test('Always: every rich value but a date and an amount of money; numbers, text and TRUE/FALSE stay text', () => {
		expect(typesetCell(quantity(5, 'm'), plain(quantity(5, 'm')), undefined, 'always')).toBe('$5\\,\\mathrm{m}$')
		expect(typesetCell(complex(3, 4), plain(complex(3, 4)), undefined, 'always')).toBe('$3 + 4i$')
		expect(typesetCell(exact(4n), plain(exact(4n)), undefined, 'always')).toBe('$4$')
		for (const value of [dateValue(46000, 'date'), quantity(12.5, 'DKK'), 0.5, 1e30, 'x', true, null]) {
			expect(typesetCell(value, plain(value), undefined, 'always')).toBeNull()
		}
	})

	test('Never: nothing', () => {
		expect(typesetCell(third, plain(third), undefined, 'never')).toBeNull()
		expect(typesetCell(quantity(5, 'm^2'), plain(quantity(5, 'm^2')), undefined, 'never')).toBeNull()
	})

	test('a number format wins: only Automatic, or none, is typeset', () => {
		const formats: NumberFormat[] = [{ kind: 'percent' }, { kind: 'number', decimals: 2 }, { kind: 'text' }, { kind: 'custom', code: '# ?/?' }]
		for (const format of formats) expect(typesetCell(third, shownText(undefined, third, format), format, 'always')).toBeNull()
		expect(typesetCell(third, shownText(undefined, third, { kind: 'automatic' }), { kind: 'automatic' }, 'needed')).toBe('$\\frac{1}{3}$')
	})

	test('a named cell showing what is written, and a value still being worked out, stay as they are', () => {
		expect(typesetCell(third, shownText('$third = EXACTLY(1/3) =', third, undefined), undefined, 'always')).toBeNull()
		const pending = interval(0, busyError({ id: 1, state: 'running', quiet: false } as never, 'working'))
		expect(typesetCell(pending, plain(pending), undefined, 'always')).toBeNull()
	})
})

describe('a sheet follows the setting', () => {
	test('the maths "Typeset answers" setting; Never while maths is off; When it reads better by default', () => {
		expect(sheetOptionsFrom({ math: { enabled: true, typesetAnswers: 'always' } }, 'en').typesetAnswers).toBe('always')
		expect(sheetOptionsFrom({ math: { enabled: false, typesetAnswers: 'always' } }, 'en').typesetAnswers).toBe('never')
		expect(sheetOptionsFrom({ math: {} }, 'en').typesetAnswers).toBe('needed')
		expect(sheetOptionsFrom({}, 'en').typesetAnswers).toBe('needed')
	})
})

/*
	──────────────────────────────
	   In the grid
	──────────────────────────────
*/

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells', 'floating-charts', 'grid-view']

/** A rune module compiled to plain JavaScript, its imports pointing at absolute paths. */
async function compiled(name: string): Promise<string> {
	const source = await Bun.file(join(here, `${name}.svelte.ts`)).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code
	return code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const rune = runeModules.find((other) => specifier === `./${other}.svelte`)
		if (rune) return `from './${rune}.svelte.js'`
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
}

let SheetSession: typeof Session
let GridView: typeof Grid
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-cell-typeset-'))
	for (const name of runeModules) await Bun.write(join(folder, `${name}.svelte.js`), await compiled(name))
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
	GridView = (await import(join(folder, 'grid-view.svelte.js'))).GridView
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A host that renders Markdown, as the sheet view and sheets in notes do (a rendering that never finishes). */
function markdownHost(): SheetHost {
	const renderMarkdown = (): RenderedMarkdown => ({ el: {} as HTMLElement, done: new Promise(() => {}), dispose() {} })
	return { openLink() {}, notify() {}, renderMarkdown } as unknown as SheetHost
}

/** A grid on a sheet of `cells` (or a spreadsheet), showing its top left. */
function gridOn(cells: Record<string, string> | Spreadsheet, host: SheetHost): Grid {
	const session = new SheetSession(host)
	session.load('sheets' in cells ? (cells as Spreadsheet) : spreadsheetWith(cells as Record<string, string>), true)
	const grid = new GridView(session)
	grid.viewport = { width: 1000, height: 600 }
	return grid
}

/** What the grid draws in a cell (row and column from 0): its text, the `$…$` drawn instead, and whether it goes through Markdown. */
function drawn(grid: Grid, row: number, col: number): { text: string; typeset: string | null; markdown: boolean } {
	const cell = grid
		.rowsIn('main')
		.flatMap((view) => view.cells)
		.find((view) => view.row === row && view.col === col)
	if (!cell) throw new Error(`no cell drawn at ${row},${col}`)
	return { text: cell.text, typeset: cell.typeset, markdown: cell.markdown }
}

describe('the grid draws a typeset cell by the Markdown path, and nothing else changes', () => {
	const cells = { A1: '=EXACTLY(1/3)', B1: '=A1*3', C1: '0.5', D1: '$\\frac12$' }

	test('premise: A1 is an exact 1/3, and B1, three of it, an exact 1, as before', () => {
		const book = workbookWith(cells)
		expect(valueOf(book, 'A1')).toEqual(third)
		expect(valueOf(book, 'B1')).toEqual(exact(1n))
	})

	test('When it reads better: A1 is drawn as `$\\frac{1}{3}$` through Markdown; the text it shows and copies stays 1/3', () => {
		const grid = gridOn(cells, markdownHost())
		expect(grid.session.options.typesetAnswers).toBe('needed')
		expect(drawn(grid, 0, 0)).toEqual({ text: '1/3', typeset: '$\\frac{1}{3}$', markdown: true })
		expect(drawn(grid, 0, 1)).toEqual({ text: '1', typeset: null, markdown: false })
		expect(drawn(grid, 0, 2)).toEqual({ text: '0.5', typeset: null, markdown: false })
		// Typed maths is drawn as before: as written.
		expect(drawn(grid, 0, 3)).toEqual({ text: '$\\frac12$', typeset: null, markdown: true })
		// Copy, sizing to fit and the values section read the session's shown text.
		expect(grid.session.shown(0, 0)).toBe('1/3')
	})

	test('typed `\\dfrac` is drawn as written and is its number; a value’s own fraction stays `\\frac`, a line high, whatever size answers take', () => {
		const full = { A1: '=EXACTLY(1/3)', B1: '$\\dfrac12$', C1: '=B1*2', D1: '$1\\dfrac{1}{2}$' }
		const grid = gridOn(full, markdownHost())
		expect(drawn(grid, 0, 1)).toEqual({ text: '$\\dfrac12$', typeset: null, markdown: true })
		const book = workbookWith(full)
		expect([valueOf(book, 'B1'), valueOf(book, 'C1'), valueOf(book, 'D1')]).toEqual([0.5, 1, 1.5])
		// (Answers in notes are `\dfrac` by default.)
		expect(drawn(grid, 0, 0).typeset).toBe('$\\frac{1}{3}$')
	})

	test('the setting changing redraws: Never draws the text again', () => {
		const grid = gridOn(cells, markdownHost())
		expect(drawn(grid, 0, 0).typeset).toBe('$\\frac{1}{3}$')
		grid.session.options = { ...grid.session.options, typesetAnswers: 'never' }
		expect(drawn(grid, 0, 0)).toEqual({ text: '1/3', typeset: null, markdown: false })
	})

	test('a number format wins: the cell’s own, and one it takes from the cell its formula starts with', () => {
		const spreadsheet = spreadsheetWith({ A1: '=EXACTLY(1/3)', B1: '=A1' })
		spreadsheet.cells[0].format = { kind: 'percent', decimals: 1 }
		const grid = gridOn(spreadsheet, markdownHost())
		// (B1's value is the exact 1/3 too: only the format it takes from A1 keeps it from being typeset.)
		expect(grid.session.value(0, 1)).toEqual(third)
		expect(drawn(grid, 0, 0)).toEqual({ text: '33.3%', typeset: null, markdown: false })
		expect(drawn(grid, 0, 1)).toEqual({ text: '33.3%', typeset: null, markdown: false })
	})

	test('where nothing renders Markdown, the cell shows its text', () => {
		const grid = gridOn(cells, { openLink() {}, notify() {} } as unknown as SheetHost)
		expect(drawn(grid, 0, 0)).toEqual({ text: '1/3', typeset: null, markdown: false })
	})

	test('until the maths is drawn, the cell shows its text, not the LaTeX', () => {
		const notYet = { version: 0, get: () => null } as unknown as MarkdownCells
		const el = { textContent: '' } as HTMLElement
		cellText(notYet, '$\\frac{1}{3}$', '1/3')(el)
		expect(el.textContent).toBe('1/3')
		// Other Markdown text shows itself meanwhile, as before.
		cellText(notYet, '**bold**')(el)
		expect(el.textContent).toBe('**bold**')
	})
})

describe('the grid draws a quote cell through Markdown', () => {
	test('its stored words, so their references show as the PDF’s characters; the same text in an ordinary cell is drawn as written', () => {
		const pasted = sheetPdfPaste('> [!quote]\n> costs \\$5 \\[sic\\] each\n> — [[Paper.pdf#page=1|Paper, p. 1]]')
		if (pasted?.kind !== 'quote') throw new Error('a quote cell')
		const spreadsheet = withQuoteCell(spreadsheetWith({ B1: 'plain words' }), 's1', { row: 0, col: 0 }, pasted)
		const grid = gridOn(spreadsheet, markdownHost())
		expect(drawn(grid, 0, 0)).toEqual({ text: 'costs &#36;5 &#91;sic&#93; each', typeset: null, markdown: true })
		expect(drawn(grid, 0, 1).markdown).toBe(false)
	})
})

describe('the grid draws a solid fill’s text in the colour that reads on it', () => {
	// Mutant killed: the cell not counted as coloured (its bold or italic words would keep the theme's
	// emphasis colour, light on a bright fill in a dark theme: `.has-color`).
	test('black or white for its words, its emphasis taking it too; a tint and a cell’s own colour as before', () => {
		const sheet = spreadsheetWith({ A1: '**bold**', B1: 'tint', C1: 'own' })
		const styled = [
			['A1', { fill: '#facc15' }],
			['B1', { fill: 'yellow' }],
			['C1', { fill: '#1e3a8a', color: 'red' }]
		] as const
		const spreadsheet = styled.reduce((s, [cell, style]) => setStyle(s, 's1', [parseRange(cell)!], style), sheet)
		const cells = gridOn(spreadsheet, markdownHost())
			.rowsIn('main')
			.flatMap((view) => view.cells)
			.filter((view) => view.row === 0 && view.col < 3)
			.sort((a, b) => a.col - b.col)
		expect(cells.map((cell) => cell.colored)).toEqual([true, false, true])
		expect(cells.map((cell) => /(?:^|; )color: ([^;]+)/.exec(cell.css)?.[1] ?? null)).toEqual(['#000000', null, 'var(--color-red)'])
	})
})
