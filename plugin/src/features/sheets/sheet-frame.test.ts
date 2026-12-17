import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'

// (As `attachments.test.ts`: the Pane's fill options read this rune module, compiled below; the rest is unused here.)
mock.module('./format-painter.svelte', () => ({ painterOf: () => ({ paint() {} }) }))

/*
	A sheet's gridlines and headings, hidden as Excel's View tab hides them: kept on the sheet's line in the file
	(`SheetData.gridlines`, `headings`), written only while hidden, carried through Excel files, and drawn by the
	real `Pane.svelte` over a real `GridView` and `SheetSession` (compiled for bun).

	→ GOTCHA: assert what an element is (counts, attribute text), never the element: bun prints a failing
	  assertion's value, and printing a happy-dom element walks its whole graph.
*/

useTestDom()
const { parseSheet, serializeSheet, readSheetNote } = await import('./format')
const { setFramePart } = await import('./edit')
const { showsFramePart } = await import('./model')
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { readXlsx } = await import('./xlsx-read')
const { writeXlsx } = await import('./xlsx-write')
const { toggleFramePart } = await import('./commands')
const { Workbook } = await import('./engine/workbook')
type Spreadsheet = import('./model').Spreadsheet
type Session = import('./session.svelte').SheetSession
type Grid = import('./grid-view.svelte').GridView
type PaneName = import('./grid-view.svelte').PaneName

const doc = window.document as unknown as Document

/** A sheet line written by a version before gridlines and headings could be hidden, as it is in notes today. */
const oldSource = [
	'{"type":"oxidian-sheet","version":1}',
	'{"sheet":"s1","name":"Sheet 1","order":0,"cols":{"0":120},"frozenRows":1}',
	'{"sheet":"s1","cell":"A1","input":"Item"}'
].join('\n')

describe('the sheet line', () => {
	test('an old file reads as showing both, and is written back exactly as it was', () => {
		const spreadsheet = parseSheet(oldSource)
		expect(showsFramePart(spreadsheet.sheets[0], 'gridlines')).toBe(true)
		expect(showsFramePart(spreadsheet.sheets[0], 'headings')).toBe(true)
		expect(serializeSheet(spreadsheet)).toBe(oldSource)
	})

	test('hidden, each is written as `false` after the keys the line had, gridlines first whichever was hidden first, and reads back hidden (mutant: the key left off the written line, or the known keys’ order)', () => {
		const hidden = setFramePart(setFramePart(parseSheet(oldSource), 's1', 'headings', false), 's1', 'gridlines', false)
		const written = serializeSheet(hidden)
		expect(written.split('\n')[1]).toBe('{"sheet":"s1","name":"Sheet 1","order":0,"cols":{"0":120},"frozenRows":1,"gridlines":false,"headings":false}')
		const back = parseSheet(written).sheets[0]
		expect([showsFramePart(back, 'gridlines'), showsFramePart(back, 'headings')]).toEqual([false, false])
	})

	test('shown again, the key goes and the line is the old one once more (mutant: `true` written instead)', () => {
		const hidden = setFramePart(parseSheet(oldSource), 's1', 'gridlines', false)
		expect(serializeSheet(setFramePart(hidden, 's1', 'gridlines', true))).toBe(oldSource)
	})

	test('only `false` hides: a value some other version might write still shows the grid', () => {
		const odd = parseSheet(oldSource.replace('"frozenRows":1', '"frozenRows":1,"gridlines":0,"headings":"no"'))
		expect(showsFramePart(odd.sheets[0], 'gridlines')).toBe(true)
		expect(showsFramePart(odd.sheets[0], 'headings')).toBe(true)
	})

	test('a spreadsheet note keeps the choice through its block', () => {
		const note = `---\noxidian-sheet: true\n---\n\`\`\`oxidian-sheet\n${serializeSheet(setFramePart(parseSheet(oldSource), 's1', 'headings', false))}\n\`\`\`\n`
		expect(showsFramePart(readSheetNote(note).spreadsheet.sheets[0], 'headings')).toBe(false)
	})
})

describe('Excel files', () => {
	/** The bytes of a spreadsheet written as an Excel file. */
	const written = (spreadsheet: Spreadsheet) => writeXlsx(spreadsheet, new Workbook(spreadsheet)).bytes

	/** The first worksheet's `<sheetView …>` as written. */
	const sheetViewOf = (spreadsheet: Spreadsheet) => {
		const files = unzipSync(written(spreadsheet))
		return /<sheetView\b[^>]*>/.exec(strFromU8(files['xl/worksheets/sheet1.xml']))?.[0] ?? ''
	}

	test('hidden gridlines and headings go out as Excel writes them, and come back in (mutant: either left out)', () => {
		const hidden = setFramePart(setFramePart(spreadsheetWith({ A1: '1' }), 's1', 'gridlines', false), 's1', 'headings', false)
		const view = sheetViewOf(hidden)
		expect(view).toContain('showGridLines="0"')
		expect(view).toContain('showRowColHeaders="0"')
		const back = readXlsx(written(hidden)).spreadsheet.sheets[0]
		expect([back.gridlines, back.headings]).toEqual([false, false])
	})

	test('a file saying `false` (the schema’s other spelling, as LibreOffice writes booleans) hides them too (mutant: only `0` read)', () => {
		const files = unzipSync(written(spreadsheetWith({ A1: '1' })))
		const sheet = strFromU8(files['xl/worksheets/sheet1.xml']).replace('<sheetView ', '<sheetView showGridLines="false" showRowColHeaders="false" ')
		const back = readXlsx(zipSync({ ...files, 'xl/worksheets/sheet1.xml': strToU8(sheet) })).spreadsheet.sheets[0]
		expect([back.gridlines, back.headings]).toEqual([false, false])
	})

	test('a sheet showing both writes neither attribute, and reads back with no key', () => {
		const shown = spreadsheetWith({ A1: '1' })
		const view = sheetViewOf(shown)
		expect(view.includes('showGridLines') || view.includes('showRowColHeaders')).toBe(false)
		const back = readXlsx(written(shown)).spreadsheet.sheets[0]
		expect('gridlines' in back || 'headings' in back).toBe(false)
	})
})

describe('drawn in the grid', () => {
	let svelte: CompiledSvelte
	let SheetSession: new (host: unknown) => Session
	let GridView: new (session: Session) => Grid
	beforeAll(async () => {
		// Svelte's client runtime reads these of the page as it loads, beyond what the maths editor's tests need.
		Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
		svelte = await compileSvelte(import.meta.dir, {
			components: ['Pane', 'PeerPlaces'],
			runes: ['session', 'markdown-cells', 'floating-charts', 'grid-view', 'fill-ui']
		})
		SheetSession = (await svelte.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
		GridView = (await svelte.load<{ GridView: typeof GridView }>('grid-view')).GridView
		// The plugin's own stylesheet, so a row's drawn border is read as the page computes it.
		styles = doc.createElement('style')
		styles.textContent = await Bun.file(`${import.meta.dir}/../../../styles.css`).text()
		doc.head.appendChild(styles)
	})
	afterAll(() => {
		styles.remove()
		svelte.remove()
	})
	let styles: HTMLStyleElement

	/**
	 * A sheet with text in A1 and a border under B2 (the user's own), its first row frozen and B2 selected, shown in a
	 * real grid view; `parts` are hidden.
	 */
	function sheetHiding(...parts: ('gridlines' | 'headings')[]) {
		let spreadsheet = spreadsheetWith({ A1: 'Item', B2: '5' })
		spreadsheet.cells[1].style = { border: { bottom: { style: 'thick', color: 'red' } } }
		spreadsheet.sheets[0].frozenRows = 1
		for (const part of parts) spreadsheet = setFramePart(spreadsheet, 's1', part, false)
		const session = new SheetSession({ openLink() {}, notify() {} })
		session.load(spreadsheet, true)
		session.select({ row: 1, col: 1 })
		const view = new GridView(session)
		view.viewport = { width: 1000, height: 600 }
		return { session, view }
	}

	/** One pane of the view drawn on the page: what it drew, and a way to take it off. */
	function draw(view: Grid, pane: PaneName) {
		const page = doc.createElement('div')
		doc.body.appendChild(page)
		const unmount = svelte.mount('Pane', page, { view, pane })
		const count = (selector: string) => page.querySelectorAll(selector).length
		const rowStyles = () => [...page.querySelectorAll('.oxidian-sheet-row')].map((row) => row.getAttribute('style') ?? '')
		const cellStyle = (row: number, col: number) => page.querySelector(`[id$="-${row}-${col}"]`)?.getAttribute('style') ?? ''
		const paneClass = () => page.querySelector('.oxidian-sheet-pane')?.getAttribute('class') ?? ''
		/** Each drawn row's bottom border width, as the stylesheet computes it. */
		const rowBorders = () => [...page.querySelectorAll('.oxidian-sheet-row')].map((row) => (window as unknown as Window).getComputedStyle(row as never).borderBottomWidth)
		/** The pane's own size, as set on it. */
		const paneSize = () => {
			const el = page.querySelector<HTMLElement>('.oxidian-sheet-pane')
			return { width: el?.style.width, height: el?.style.height }
		}
		return {
			count,
			rowStyles,
			rowBorders,
			paneSize,
			cellStyle,
			paneClass,
			remove() {
				unmount()
				page.remove()
			}
		}
	}

	/** The column letters, row numbers and select-all corners drawn in all four panes. */
	function headingsOf(view: Grid) {
		const out = { letters: 0, numbers: 0, corners: 0, headerRows: 0 }
		for (const pane of ['corner', 'top', 'left', 'main'] as const) {
			const drawn = draw(view, pane)
			out.letters += drawn.count('.oxidian-sheet-col-header')
			out.numbers += drawn.count('.oxidian-sheet-row-header')
			out.corners += drawn.count('.oxidian-sheet-corner-button')
			out.headerRows += drawn.count('.oxidian-sheet-header-row, .oxidian-sheet-header-line')
			drawn.remove()
		}
		return out
	}

	test('shown, the grid has its lines: a vertical line per column and each row’s bottom edge', () => {
		const { view } = sheetHiding()
		const main = draw(view, 'main')
		expect(main.count('.oxidian-sheet-vline')).toBeGreaterThan(0)
		const borders = main.rowBorders()
		expect(borders.length).toBeGreaterThan(0)
		// (happy-dom computes no width from the shorthand `1px solid var(…)`; what matters is that none is taken away.)
		expect(borders.includes('0px')).toBe(false)
		expect(main.paneClass()).not.toContain('is-gridless')
		main.remove()
	})

	test('hidden, no gridline is drawn, while the user’s border, the selection and the active cell are (mutant: lines drawn, or the row edges kept)', () => {
		const { view } = sheetHiding('gridlines')
		const main = draw(view, 'main')
		expect(main.count('.oxidian-sheet-vline')).toBe(0)
		const rows = main.rowStyles()
		expect(rows.length).toBeGreaterThan(0)
		// (Its width, not its colour: forced-colors mode repaints a transparent border.)
		expect(main.paneClass()).toContain('is-gridless')
		expect(main.rowBorders().every((width) => width === '0px')).toBe(true)
		expect(main.cellStyle(1, 1)).toContain('var(--color-red)')
		expect(main.count('.oxidian-sheet-outline.is-active')).toBe(1)
		expect(main.count('.oxidian-sheet-outline.is-selection')).toBe(1)
		main.remove()
	})

	test('hidden gridlines keep the frozen rows’ divider', () => {
		const { view } = sheetHiding('gridlines')
		const top = draw(view, 'top')
		expect(top.paneClass()).toContain('has-frozen-rows')
		top.remove()
	})

	test('shown, the headings are drawn and take their room', () => {
		const { view } = sheetHiding()
		const { letters, numbers, corners, headerRows } = headingsOf(view)
		expect([letters > 0, numbers > 0, corners, headerRows > 0]).toEqual([true, true, 1, true])
		expect(view.rectOf({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } })).toMatchObject({ x: 46, y: 24 })
		expect(view.hit(5, 5).region).toBe('corner')
	})

	test('hidden, no row number, column letter or corner is drawn, and the cells start at the edge (mutant: headers drawn, or their room kept)', () => {
		const { view } = sheetHiding('headings')
		// (No empty header row either, which a screen reader would still be handed.)
		expect(headingsOf(view)).toEqual({ letters: 0, numbers: 0, corners: 0, headerRows: 0 })
		expect(view.rectOf({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } })).toMatchObject({ x: 0, y: 0 })
		expect(view.layout.width).toBe(view.layout.cols.total)
		// A press at the top-left corner lands on A1, not on a corner that isn't there.
		expect(view.hit(5, 5)).toEqual({ region: 'cell', row: 0, col: 0 })
	})

	test('hidden headings move everything placed on the cells to the edge with them (mutant: any one place still counting their room)', () => {
		const { session, view } = sheetHiding('headings')
		session.apply((s) => ({ ...s, sheets: [{ ...s.sheets[0], filter: { range: 'A2:B5', columns: {} } }] }))
		const main = draw(view, 'main')
		// B2 drawn at its column's start and its row's top, and its row with it.
		expect(main.cellStyle(1, 1)).toContain('left: 100px')
		main.remove()
		expect(view.rowsIn('main').find((row) => row.row === 1)?.top).toBe(24)
		expect(view.filterButtons('main').map((button) => [button.x, button.y])).toEqual([
			[100 - 20, 24 + 3],
			[200 - 20, 24 + 3]
		])
		// Page Down: the view's height less the frozen row, in rows (one more than with the letters there).
		expect(view.pageRows()).toBe(Math.floor((600 - 24) / 24))
		expect(view.screenRect(1, 1)).toMatchObject({ x: 100, y: 24 })
		// A chart on B2 floats over B2, and a drag that hasn't moved leaves it there.
		const chart = { chart: 'c1', sheet: 's1', anchor: { cell: 'B2', dx: 0, dy: 0, width: 200, height: 100 }, definition: { type: 'plot' as const, plot: 'y = x' } }
		expect(view.charts.box(chart)).toMatchObject({ x: 100, y: 24 })
		view.charts.beginPlacing(chart, 'move', 0, 0)
		view.charts.place(0, 0)
		expect(view.charts.placing?.anchor).toMatchObject({ cell: 'B2', dx: 0, dy: 0 })
		// The gridlines: column A's right edge, and the scrolling rows starting under the frozen one.
		expect(view.gridlines('main')[0]).toBe(100 - 1)
		expect(view.rowSpan('main').top).toBe(24)
		// A press inside B3 (not just near the corner) finds B3.
		expect(view.hit(120, 60)).toEqual({ region: 'cell', row: 2, col: 1 })
		// The frozen row's pane is the frozen row's height, the left pane (no frozen columns) nothing wide.
		const top = draw(view, 'top')
		expect(top.paneSize().height).toBe('24px')
		top.remove()
		const left = draw(view, 'left')
		expect(left.paneSize().width).toBe('0px')
		left.remove()
	})

	test('hidden headings: a scroll back to a cell, a peer’s name tag and a lone active cell are placed from the edge too (mutant: the letters’ room kept there)', () => {
		const { session, view } = sheetHiding('headings')
		// Scrolled past B3: bringing it back puts it right under the frozen row, at the left edge.
		const scrolledTo: unknown[] = []
		view.scroller = { clientHeight: 600, clientWidth: 1000, scrollTo: (to: unknown) => scrolledTo.push(to) } as never
		view.scroll = { top: 240, left: 300 }
		view.reveal({ row: 2, col: 1 })
		expect(scrolledTo).toEqual([{ top: 24, left: 100 }])

		// Someone else on B3: their tag fits above it, under the frozen row.
		const peer = { id: 7, name: 'Peer', color: '#3949ab', place: { kind: 'sheet', sheet: 's1', ranges: [{ r1: 2, c1: 1, r2: 2, c2: 1 }], row: 2, col: 1, editing: false } }
		const watched = new (GridView as unknown as new (session: Session, options: { peers: () => unknown[] }) => Grid)(session, { peers: () => [peer] })
		watched.viewport = { width: 1000, height: 600 }
		expect(watched.peerMarks[0]?.tag?.top).toBe(48 - 16)

		// Every column frozen: the scrolling pane has none to draw, and still holds the active cell, past them.
		session.apply((s) => ({ ...s, sheets: [{ ...s.sheets[0], frozenRows: 0, frozenCols: 26 }] }))
		session.select({ row: 2, col: 30 })
		expect(view.rowsIn('main').map((row) => [row.row, row.top])).toEqual([[2, 48]])
	})

	test('hiding the headings keeps the gridlines, and hiding the gridlines keeps the headings', () => {
		const noHeadings = draw(sheetHiding('headings').view, 'main')
		expect(noHeadings.count('.oxidian-sheet-vline')).toBeGreaterThan(0)
		noHeadings.remove()
		const { letters, numbers, corners } = headingsOf(sheetHiding('gridlines').view)
		expect([letters > 0, numbers > 0, corners]).toEqual([true, true, 1])
	})

	test('the toggle hides the shown sheet’s gridlines, redraws at once, and undo brings them back (mutant: the toggle a no-op)', () => {
		const { session, view } = sheetHiding()
		const main = draw(view, 'main')
		expect(main.count('.oxidian-sheet-vline')).toBeGreaterThan(0)
		toggleFramePart(session, 'gridlines')
		svelte.flush()
		expect(session.sheet.gridlines).toBe(false)
		expect(main.count('.oxidian-sheet-vline')).toBe(0)
		session.undo()
		svelte.flush()
		expect('gridlines' in session.sheet).toBe(false)
		expect(main.count('.oxidian-sheet-vline')).toBeGreaterThan(0)
		main.remove()
	})

	test('the toggle acts on the tab it is given, which need not be the one shown', () => {
		const session = new SheetSession({ openLink() {}, notify() {} })
		session.load(spreadsheetWith({ A1: '1' }, ['Other']), true)
		toggleFramePart(session, 'headings', 's2')
		expect(session.spreadsheet.sheets.map((sheet) => showsFramePart(sheet, 'headings'))).toEqual([true, false])
	})

	test('a read-only grid (an embed in a note) follows the sheet’s saved choice', () => {
		const { session } = sheetHiding('gridlines', 'headings')
		const embedded = new (GridView as unknown as new (session: Session, options: { readonly: boolean }) => Grid)(session, { readonly: true })
		embedded.viewport = { width: 1000, height: 600 }
		const main = draw(embedded, 'main')
		expect(main.count('.oxidian-sheet-vline')).toBe(0)
		main.remove()
		expect(headingsOf(embedded)).toEqual({ letters: 0, numbers: 0, corners: 0, headerRows: 0 })
	})
})
