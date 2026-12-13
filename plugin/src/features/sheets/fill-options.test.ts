import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { parseRange } from './address'
import { cellAt } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { canRefill, dragFill, fillChoices, refill } from './fill-options'
import { flashFillColumn } from './flash-fill-command'
import { fillTyped } from './commands'
import { sheetValuesSection, writeSheetWithValues } from './note-values'
import { newSheetNote, parseSheet, serializeSheet } from './format'
import { sheetPdfPaste, withQuoteCell } from './pdf-parts'
import { quoteWords, shownQuoteWords } from './quote-words'
import { escapeQuoted } from '../pdf/core/markdown-escape'
import { writeFlashFill } from './flash-fill-wiring'
import type { Spreadsheet } from './model'
import type { SheetSession as Session } from './session.svelte'

/*
	The fill handle's options and Flash Fill on a real `SheetSession` (compiled for bun, as `session.test.ts`
	does): what a drag fills, an option filling again from before the drag as one undo step, and Flash
	Fill writing empty cells in one step.
*/

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells']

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
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-fill-'))
	for (const name of runeModules) await Bun.write(join(folder, `${name}.svelte.js`), await compiled(name))
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A real session on `spreadsheet` with `range` selected; its notices collected. */
function sessionOn(spreadsheet: Spreadsheet, range: string) {
	const notices: string[] = []
	const session = new SheetSession({ openLink() {}, notify: (message: string) => notices.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
	session.load(spreadsheet, true)
	const selected = parseRange(range)!
	session.select(selected.start)
	session.selection = { ...session.selection, ranges: [selected] }
	return { session, notices }
}

/** The inputs of a column's cells, from row 1. */
const column = (session: Session, letter: string, rows: number) => Array.from({ length: rows }, (_, i) => cellAt(session.spreadsheet, 's1', parseRange(`${letter}${i + 1}`)!.start)?.input ?? '')

describe('a drag of the fill handle', () => {
	test('continues month names in the app’s language and the user’s own lists', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: 'januar', B1: 'Low' }), 'A1:B1')
		session.options = { ...session.options, fill: { lists: [['Low', 'Medium', 'High']], languages: ['da', 'en'], flashFillPreview: true } }
		dragFill(session, parseRange('A1:B3')!)
		expect(column(session, 'A', 3)).toEqual(['januar', 'februar', 'marts'])
		expect(column(session, 'B', 3)).toEqual(['Low', 'Medium', 'High'])
	})

	test('Jan → Feb in English', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: 'Jan' }), 'A1')
		dragFill(session, parseRange('A1:A3')!)
		expect(column(session, 'A', 3)).toEqual(['Jan', 'Feb', 'Mar'])
	})
})

describe('Fill options', () => {
	test('Copy cells fills again from before the drag, and one undo goes back to before the drag', () => {
		const before = spreadsheetWith({ A1: '1', A2: '2' })
		const { session } = sessionOn(before, 'A1:A2')
		const drag = dragFill(session, parseRange('A1:A4')!)!
		expect(column(session, 'A', 4)).toEqual(['1', '2', '3', '4'])

		const copied = refill(session, drag, 'copy')!
		expect(column(session, 'A', 4)).toEqual(['1', '2', '1', '2'])
		expect(copied.mode).toBe('copy')

		// Back to a series, then undo: the history holds the drag once.
		refill(session, copied, 'series')
		expect(column(session, 'A', 4)).toEqual(['1', '2', '3', '4'])
		session.undo()
		expect(session.spreadsheet).toBe(before)
	})

	test('no longer once anything else has changed', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: '1', A2: '2' }), 'A1:A2')
		const drag = dragFill(session, parseRange('A1:A4')!)!
		session.apply((s) => writeFlashFill(s, 's1', 2, [{ row: 0, value: 'x' }]))
		expect(canRefill(session, drag)).toBe(false)
		expect(refill(session, drag, 'copy')).toBeNull()
		expect(column(session, 'A', 4)).toEqual(['1', '2', '3', '4'])
	})

	test('offers what fits the source: date units for dates, trends for numbers, Flash Fill down one column', () => {
		const titles = (inputs: Record<string, string>, source: string, to: string) =>
			fillChoices(spreadsheetWith(inputs), { sheetId: 's1', source: parseRange(source)!, to: parseRange(to)! }).map((c) => c.mode)
		expect(titles({ A1: '2026-01-31' }, 'A1', 'A3')).toEqual(['copy', 'series', 'formatsOnly', 'withoutFormats', 'days', 'weekdays', 'months', 'years', 'flash'])
		expect(titles({ A1: '2', A2: '4' }, 'A1:A2', 'A1:A5')).toEqual(['copy', 'series', 'formatsOnly', 'withoutFormats', 'linear', 'growth', 'flash'])
		expect(titles({ A1: 'Jan', B1: 'Feb' }, 'A1:B1', 'A1:B3')).toEqual(['copy', 'series', 'formatsOnly', 'withoutFormats'])
	})

	test('a lone number is copied, with Copy cells ticked; Fill series steps it by 1, as Excel does', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: '5' }), 'A1')
		const drag = dragFill(session, parseRange('A1:A3')!)!
		expect(column(session, 'A', 3)).toEqual(['5', '5', '5'])
		expect(drag.mode).toBe('copy')
		const series = refill(session, drag, 'series')!
		expect(column(session, 'A', 3)).toEqual(['5', '6', '7'])
		expect(series.mode).toBe('series')
	})

	test('across, each row is its own lone number: Fill series steps each by 1', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: '5', A2: '10' }), 'A1:A2')
		const drag = dragFill(session, parseRange('A1:C2')!)!
		expect(drag.mode).toBe('copy')
		refill(session, drag, 'series')
		const row = (n: number) => ['A', 'B', 'C'].map((letter) => cellAt(session.spreadsheet, 's1', parseRange(`${letter}${n}`)!.start)?.input)
		expect([row(1), row(2)]).toEqual([
			['5', '6', '7'],
			['10', '11', '12']
		])
	})

	test('a series is ticked as one', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: '1', A2: '2' }), 'A1:A2')
		expect(dragFill(session, parseRange('A1:A4')!)!.mode).toBe('series')
	})

	test('a choice that changes nothing keeps the drag and its options, and says so', () => {
		const { session, notices } = sessionOn(spreadsheetWith({ A1: 'x' }), 'A1')
		const drag = dragFill(session, parseRange('A1:A3')!)!
		// (Flash Fill with nothing beside the column writes nothing: the drag comes back, and Flash Fill says why.)
		expect(refill(session, drag, 'flash')).toBe(drag)
		expect(column(session, 'A', 3)).toEqual(['x', 'x', 'x'])
		expect(canRefill(session, drag)).toBe(true)
		expect(notices).toEqual(['Flash Fill: put it next to a column of data, with an example or two typed in.'])
		// (Text that doesn't count on fills as a copy whichever way: the same cells.)
		const series = refill(session, drag, 'series')!
		expect(column(session, 'A', 3)).toEqual(['x', 'x', 'x'])
		expect(canRefill(session, series)).toBe(true)
		expect(notices.slice(1)).toEqual(['Fill options: “Fill series” leaves these cells as they were.'])
		// (Formatting only does change them: plain cells have no look to copy, so the copied text goes.)
		refill(session, series, 'formatsOnly')
		expect(column(session, 'A', 3)).toEqual(['x', '', ''])
		expect(notices).toHaveLength(2)
	})

	test('Growth trend: 2, 4 → 8, 16', () => {
		const { session } = sessionOn(spreadsheetWith({ A1: '2', A2: '4' }), 'A1:A2')
		const drag = dragFill(session, parseRange('A1:A4')!)!
		refill(session, drag, 'growth')
		expect(column(session, 'A', 4)).toEqual(['2', '4', '8', '16'])
	})

	test('Flash Fill instead of the drag: the dragged-over cells learnt from the one dragged', () => {
		const before = spreadsheetWith({ A1: 'Priyanka Opera', A2: 'Amitabh Watchman', A3: 'Shah Rukh Don', B1: 'Priyanka' })
		const { session } = sessionOn(before, 'B1')
		const drag = dragFill(session, parseRange('B1:B3')!)!
		expect(column(session, 'B', 3)).toEqual(['Priyanka', 'Priyanka', 'Priyanka'])
		refill(session, drag, 'flash')
		expect(column(session, 'B', 3)).toEqual(['Priyanka', 'Amitabh', 'Shah'])
		session.undo()
		expect(session.spreadsheet).toBe(before)
	})
})

describe('Flash Fill on a sheet', () => {
	test('Ctrl+E: the empty cells of the column, as one undo step, with a notice saying what it learnt', () => {
		const before = spreadsheetWith({ A1: 'Messy data', B1: 'First name', A2: 'Priyanka Opera 3/7/1982', B2: 'Priyanka', A3: 'Amitabh Watchman 14/1/1963', A4: 'Shah Rukh Don 10/12/1978' })
		const { session, notices } = sessionOn(before, 'B2')
		expect(flashFillColumn(session)).toBe(true)
		expect(column(session, 'B', 4)).toEqual(['First name', 'Priyanka', 'Amitabh', 'Shah'])
		expect(notices).toEqual(['Flash Fill: the 1st word of column A'])
		session.undo()
		expect(session.spreadsheet).toBe(before)
	})

	test('no pattern: nothing written, and a notice says so', () => {
		const before = spreadsheetWith({ A1: 'abc', B1: 'zzz9', A2: 'def' })
		const { session, notices } = sessionOn(before, 'B1')
		expect(flashFillColumn(session)).toBe(false)
		expect(session.spreadsheet).toBe(before)
		expect(notices).toEqual(['Flash Fill found no pattern.'])
	})

	test('an accepted preview goes in with the example typed, as one undo step', () => {
		const before = spreadsheetWith({ A1: 'Priyanka Opera', A2: 'Amitabh Watchman', A3: 'Shah Rukh Don', B1: 'Priyanka' })
		const { session } = sessionOn(before, 'B2')
		session.startEdit({ text: 'Amitabh' })
		session.commitEdit('enter', (s) => writeFlashFill(s, 's1', 1, [{ row: 2, value: 'Shah' }]))
		expect(column(session, 'B', 3)).toEqual(['Priyanka', 'Amitabh', 'Shah'])
		session.undo()
		expect(session.spreadsheet).toBe(before)
	})
})

describe('Flash Fill over quote cells', () => {
	/** A quote of these words in a cell, made as a real paste makes it. */
	const quoted = (sheet: Spreadsheet, address: string, words: string) => {
		const pasted = sheetPdfPaste(`> [!quote]\n> ${escapeQuoted(words)}\n> — [[Paper.pdf#page=1|Paper, p. 1]]`)
		if (pasted?.kind !== 'quote') throw new Error('a quote cell')
		return withQuoteCell(sheet, 's1', parseRange(address)!.start, pasted)
	}

	/** The review's terms column, with quotes of `lead` + each term pasted into the first `quotes` rows of B. */
	const termsSheet = (lead: string, quotes: number) => {
		let sheet = spreadsheetWith({ A1: 'Smith', A2: 'Jones', A3: 'Brown', A4: 'Green' })
		for (const [row, term] of ['Smith', 'Jones'].slice(0, quotes).entries()) sheet = quoted(sheet, `B${row + 1}`, `${lead}${term}`)
		return sheet
	}

	/** What the sheet writes into a note: its values section and the note *Move to its own spreadsheet note* makes. */
	const written = (session: Session) => [sheetValuesSection(session.spreadsheet, session.workbook), writeSheetWithValues(newSheetNote(), session.spreadsheet, session.workbook)]

	/** Anything in Markdown that loads or runs: a tag, Templater, or a `{{` once backslash escapes are read away. */
	const live = (markdown: string) => /(?<!\\)(?:\\\\)*<[A-Za-z/!?%]/.test(markdown.replaceAll(/<!-- \/?oxidian-[\w-]+ -->/g, '')) || markdown.replace(/\\(.)/g, '$1').includes('{{')

	/** The review's measured quote openings. */
	const leads = ['<img src=https://example.invalid/VERIFY-refs-flash.png> ', '<%* /* VERIFY-refs-flash-tp */ %> ', '{{$secret}} ']

	test('learning from quote cells among its examples, Ctrl/Cmd+E writes every text stored', () => {
		for (const lead of leads) {
			for (const [quotes, at] of [[2, 'B3'], [1, 'B2']] as const) {
				const { session } = sessionOn(termsSheet(lead, quotes), at)
				expect(flashFillColumn(session)).toBe(true)
				const filled = column(session, 'B', 4).slice(quotes)
				// (Premise: it did learn the quote's opening, so the rows below carry it.)
				expect(filled.map((input) => shownQuoteWords(input))).toEqual(['Jones', 'Brown', 'Green'].slice(quotes - 1).map((term) => `${lead}${term}`))
				expect({ lead, quotes, live: written(session).some(live) }).toEqual({ lead, quotes, live: false })
			}
		}
	})

	test('a row whose source is a quote cell is written stored, though no example is a quote', () => {
		let sheet = spreadsheetWith({ A1: 'Smith', A2: 'Jones', B1: 'Smith', B2: 'Jones' })
		sheet = quoted(sheet, 'A3', '<img src=https://example.invalid/VERIFY-refs-row.png> Brown')
		const { session } = sessionOn(sheet, 'B1')
		expect(flashFillColumn(session)).toBe(true)
		expect(shownQuoteWords(column(session, 'B', 3)[2])).toBe('<img src=https://example.invalid/VERIFY-refs-row.png> Brown')
		expect(written(session).some(live)).toBe(false)
	})

	test('the Flash Fill choice after dragging a quote cell’s fill handle writes every text stored', () => {
		for (const lead of leads) {
			const { session } = sessionOn(termsSheet(lead, 1), 'B1')
			const drag = dragFill(session, parseRange('B1:B4')!)!
			refill(session, drag, 'flash')
			expect(shownQuoteWords(column(session, 'B', 4)[3])).toBe(`${lead}Green`)
			expect({ lead, live: written(session).some(live) }).toEqual({ lead, live: false })
		}
	})

	test('a number it makes from quotes is written as a number, so a SUM over them counts it', () => {
		let sheet = spreadsheetWith({ B1: '5', B2: '7', C1: '=SUM(B1:B4)' })
		;['The price is $5 each', 'The price is $7 each', 'The price is $9 each', 'The price is $12 each'].forEach((words, row) => {
			sheet = quoted(sheet, `A${row + 1}`, words)
		})
		const { session } = sessionOn(sheet, 'B1')
		expect(flashFillColumn(session)).toBe(true)
		expect(column(session, 'B', 4)).toEqual(['5', '7', '9', '12'])
		expect(session.value(0, 2)).toBe(33)
	})

	test('a quote cell is edited as the words it shows, and stays a quote cell holding them safe', () => {
		const sheet = quoted(spreadsheetWith({}), 'A1', 'Results <img src=https://example.invalid/ed.png> shown')
		const { session } = sessionOn(sheet, 'A1')
		session.startEdit()
		expect(session.editing?.text).toBe('Results <img src=https://example.invalid/ed.png> shown')
		// Opened and left as it was: nothing written.
		session.commitEdit()
		expect(session.spreadsheet).toBe(sheet)
		session.select({ row: 0, col: 0 })
		session.startEdit()
		session.updateEdit('Results <img src=https://example.invalid/ed.png> shown here', 10)
		session.commitEdit()
		const edited = cellAt(session.spreadsheet, 's1', { row: 0, col: 0 })!
		expect(edited.input).toBe(quoteWords('Results <img src=https://example.invalid/ed.png> shown here'))
		expect(edited.source).toBe('[[Paper.pdf#page=1|Paper, p. 1]]')
		// Typed over, it is the person's own words: an ordinary cell.
		session.select({ row: 0, col: 0 })
		session.startEdit({ text: 'my words' })
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', { row: 0, col: 0 })).toEqual({ sheet: 's1', cell: 'A1', input: 'my words' })
	})

	test('an edit opened on a quote cell is stored as a quote’s, though a sync took the cell’s source while it was open', () => {
		for (const words of ['Results <img src="https://example.invalid/VERIFY-refs-race.png"> shown', '=CHAR(60)&"img src=https://example.invalid/race.png>"']) {
			const sheet = quoted(spreadsheetWith({}), 'A1', words)
			const { session } = sessionOn(sheet, 'A1')
			session.startEdit()
			// Another device's version arrives: A1 lost its source (typed over there, or a merge), its input as it was.
			const { source: _, ...bare } = cellAt(sheet, 's1', { row: 0, col: 0 })!
			session.load({ ...sheet, cells: [bare] }, false)
			session.updateEdit(`${words} (checked)`, words.length + 10)
			session.commitEdit()
			const cell = cellAt(session.spreadsheet, 's1', { row: 0, col: 0 })!
			expect(cell).toEqual({ sheet: 's1', cell: 'A1', input: quoteWords(`${words} (checked)`), source: '[[Paper.pdf#page=1|Paper, p. 1]]' })
		}
	})

	test('a number-shaped quote edited stays text and a quote cell, through a read of the block', () => {
		const sheet = quoted(spreadsheetWith({}), 'A1', '1990')
		const { session } = sessionOn(sheet, 'A1')
		session.startEdit()
		expect(session.editing?.text).toBe('1990')
		session.updateEdit('1991', 4)
		session.commitEdit()
		const read = parseSheet(serializeSheet(session.spreadsheet))
		expect(cellAt(read, 's1', { row: 0, col: 0 })).toEqual({ sheet: 's1', cell: 'A1', input: "'1991", source: '[[Paper.pdf#page=1|Paper, p. 1]]' })
		// (Words a typed entry would give a format, `1 1/2`, are the PDF's words: no format comes with them.)
		session.select({ row: 0, col: 0 })
		session.startEdit()
		session.updateEdit('1 1/2', 5)
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', { row: 0, col: 0 })).toEqual({ sheet: 's1', cell: 'A1', input: '1 1/2', source: '[[Paper.pdf#page=1|Paper, p. 1]]' })
	})

	test('Ctrl/Cmd+Enter from a quote cell’s words writes them stored, never as they show', () => {
		const sheet = quoted(spreadsheetWith({}), 'A1', 'Results <img src=https://example.invalid/ce.png> shown')
		const { session } = sessionOn(sheet, 'A1')
		session.selection = { ...session.selection, ranges: [parseRange('A1:A3')!] }
		session.startEdit()
		session.commitToSelection(fillTyped)
		expect(column(session, 'A', 3).every((input) => !input.includes('<'))).toBe(true)
	})

	test('learns from the words the grid shows, and what it writes from them is stored safe', () => {
		let sheet = spreadsheetWith({ B1: '[sic] here', B2: '[sic] here' })
		sheet = quoted(sheet, 'A1', 'See [12] and [sic] here')
		sheet = quoted(sheet, 'A2', 'See [14] and [sic] here')
		sheet = quoted(sheet, 'A3', 'See [b] and <img src=https://example.invalid/ff4.png> here')
		const { session } = sessionOn(sheet, 'B1')
		expect(flashFillColumn(session)).toBe(true)
		const written = cellAt(session.spreadsheet, 's1', { row: 2, col: 1 })?.input ?? ''
		// (Which slice it learns is Flash Fill's choice; the row's tag is in what it writes.)
		expect(shownQuoteWords(written)).toEndWith('<img src=https://example.invalid/ff4.png> here')
		const rows = sheetValuesSection(session.spreadsheet, session.workbook).split('\n').filter((line) => line.startsWith('|'))
		expect(rows.join('\n')).not.toMatch(/(?<!\\)(\\\\)*<img/)
	})
})
