import { fillTyped } from './commands'
import { describe, expect, test } from 'bun:test'
import { formatCell, parseCell } from './address'
import { cellAt, setInputs } from './edit'
import type { CellData, Spreadsheet } from './model'
import { enteredInput, listExtension, typeIntoList, typeIntoSelection, type CellReader } from './typed-entry'

/** 2026-12-11 at 15:30, local time. */
const now = new Date(2026, 11, 11, 15, 30)

/** What saving `text`, typed over a cell (or opened on `original`), writes. */
const enteredText = (text: string, format: Parameters<typeof enteredInput>[1], at: Date, original: string | null = null) => enteredInput({ text, original }, format, at).text

describe('date words become the date (mutant: the offset dropped, or text-formatted cells converted)', () => {
	test.each([
		['@today', '2026-12-11'],
		['@Tomorrow', '2026-12-12'],
		['@yesterday', '2026-12-10'],
		['@i dag', '2026-12-11'],
		['@i morgen', '2026-12-12'],
		['@i går', '2026-12-10']
	])('%s is saved as %s', (word, date) => {
		expect(enteredText(word, undefined, now)).toBe(date)
	})

	test('across a month and a year', () => {
		expect(enteredText('@tomorrow', undefined, new Date(2026, 11, 31, 23, 59))).toBe('2027-01-01')
	})

	test('other text, a date word in longer text, and any typing in a text-formatted cell are saved as typed', () => {
		expect(enteredText('@today is fine', undefined, now)).toBe('@today is fine')
		expect(enteredText('=TODAY()', undefined, now)).toBe('=TODAY()')
		expect(enteredText('@today', { kind: 'text' }, now)).toBe('@today')
		// A bare word is a label (a column headed "Today").
		expect(enteredText('Today', undefined, now)).toBe('Today')
		expect(enteredText('i dag', undefined, now)).toBe('i dag')
	})
})

describe('a day and month typed (mutant: month first tried first, or no fallback)', () => {
	test.each([
		['1/2', '2026-02-01'],
		['10/12', '2026-12-10'],
		['24/12', '2026-12-24'],
		['8/10', '2026-10-08'],
		['12/25', '2026-12-25'],
		['29/2', '29/2'],
		['13/13', '13/13'],
		['0/5', '0/5'],
		['1/2/26', '1/2/26'],
		['123/4', '123/4']
	])('%s is saved as %s', (typed, saved) => {
		expect(enteredText(typed, undefined, now)).toBe(saved)
	})
})

describe('a fraction typed (mutant: the whole part not required, or an improper one read)', () => {
	test('a whole number and a proper fraction become the number, with a fraction format', () => {
		expect(enteredInput({ text: '1 1/2', original: null }, undefined, now)).toEqual({ text: '1.5', format: { kind: 'custom', code: '# ?/?' } })
		expect(enteredInput({ text: '0 1/2', original: null }, undefined, now)).toEqual({ text: '0.5', format: { kind: 'custom', code: '# ?/?' } })
		expect(enteredInput({ text: '-2 3/16', original: null }, undefined, now)).toEqual({ text: '-2.1875', format: { kind: 'custom', code: '# ??/??' } })
	})

	test('a cell with a format of its own keeps it; an improper or four-digit fraction stays text', () => {
		expect(enteredInput({ text: '1 1/2', original: null }, { kind: 'number', decimals: 2 }, now)).toEqual({ text: '1.5' })
		expect(enteredInput({ text: '1 3/2', original: null }, undefined, now)).toEqual({ text: '1 3/2' })
		expect(enteredInput({ text: '1 1/1000', original: null }, undefined, now)).toEqual({ text: '1 1/1000' })
		expect(enteredInput({ text: '1 1/0', original: null }, undefined, now)).toEqual({ text: '1 1/0' })
	})
})

describe('only what was typed in this edit is read (mutant: the unchanged check or the completion dropped)', () => {
	test('a cell opened on `@today`, `10/12` or `1 1/2` and saved unchanged keeps its text', () => {
		for (const text of ['@today', '10/12', '1 1/2']) expect(enteredInput({ text, original: text }, undefined, now)).toEqual({ text })
	})

	test('a changed edit is read', () => {
		expect(enteredText('@today', undefined, now, '@yesterday')).toBe('2026-12-11')
	})

	test('an AutoComplete entry still shown is saved in its own case and never read as a date word', () => {
		const completion = { text: '@today', entry: '@Today' }
		expect(enteredInput({ text: '@today', original: null, completion }, undefined, now)).toEqual({ text: '@Today' })
		// The entry's input as stored, not the text it shows: `'0045` stays text.
		expect(enteredInput({ text: '0045', original: null, completion: { text: '0045', entry: "'0045" } }, undefined, now)).toEqual({ text: "'0045" })
		expect(enteredInput({ text: 'todax', original: null, completion }, undefined, now)).toEqual({ text: 'todax' })
	})
})

/** Cell lines of sheet `s1` from addresses to inputs, or to whole lines. */
function cells(entries: Record<string, string | Partial<CellData>>): CellData[] {
	return Object.entries(entries).map(([cell, entry]) => ({ sheet: 's1', cell, ...(typeof entry === 'string' ? { input: entry } : entry) }))
}

/** A reader over some cell lines. */
function reader(lines: CellData[]): CellReader {
	const byAddress = new Map(lines.map((line) => [line.cell, line]))
	return (row, col) => byAddress.get(formatCell({ row, col }))
}

const bold = { bold: true }
const dkk = { kind: 'currency' as const, currency: 'DKK', decimals: 2 }

/** A list with a header, three rows of an item, an amount in DKK and a doubled amount. */
const list = cells({
	A1: 'Item',
	B1: 'Amount',
	C1: 'Double',
	A2: { input: 'Pen', style: bold },
	B2: { input: '2', format: dkk },
	C2: '=B2*2',
	A3: { input: 'Ink', style: bold },
	B3: { input: '3', format: dkk },
	C3: '=B3*2',
	A4: { input: 'Pad', style: bold },
	B4: { input: '5', format: dkk },
	C4: '=b4*2'
})

describe('Ctrl+Enter into a selection (mutant: a text-formatted target converted, or the fraction format over a target’s own)', () => {
	const sheet = (lines: CellData[]) => ({ sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0 }], cells: lines, names: [] }) as unknown as Spreadsheet
	const range = { start: parseCell('A1')!, end: parseCell('A3')! }
	/** A stand-in for the fill: the input into every cell of A1:A3. */
	const write = (s: Spreadsheet, input: string) => setInputs(s, 's1', [0, 1, 2].map((row) => ({ row, col: 0, input })))
	const at = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)

	test('`10/12` is a date in every cell but the one formatted as text, which keeps what was typed', () => {
		const before = sheet(cells({ A2: { format: { kind: 'text' } } }))
		const after = typeIntoSelection(before, 's1', [range], { text: '10/12', original: null }, write, now)
		expect([at(after, 'A1')?.input, at(after, 'A2')?.input, at(after, 'A3')?.input]).toEqual(['2026-12-10', '10/12', '2026-12-10'])
	})

	test('`1 1/2`: the fraction format on targets with no format of their own', () => {
		const before = sheet(cells({ A2: { format: { kind: 'text' } }, A3: { format: { kind: 'number', decimals: 2 } } }))
		const after = typeIntoSelection(before, 's1', [range], { text: '1 1/2', original: null }, write, now)
		expect(at(after, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: '1.5', format: { kind: 'custom', code: '# ?/?' } })
		expect(at(after, 'A2')).toEqual({ sheet: 's1', cell: 'A2', input: '1 1/2', format: { kind: 'text' } })
		expect(at(after, 'A3')).toEqual({ sheet: 's1', cell: 'A3', input: '1.5', format: { kind: 'number', decimals: 2 } })
	})
})

describe('Ctrl+Enter keeps each target’s bold (mutant: the text-formatted target written bare, or the format filter blind to emphasis)', () => {
	const sheet = (lines: CellData[]) => ({ sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0 }], cells: lines, names: [] }) as unknown as Spreadsheet
	const range = { start: parseCell('A1')!, end: parseCell('A3')! }
	// The real fill Ctrl+Enter uses, which keeps each target’s emphasis.
	const write = (s: Spreadsheet, input: string) => fillTyped(s, 's1', [range], input, parseCell('A1')!)
	const at = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)

	test('a bold text-formatted target keeps its bold round what was typed', () => {
		const before = sheet(cells({ A2: { input: '**old**', format: { kind: 'text' } } }))
		const after = typeIntoSelection(before, 's1', [range], { text: '10/12', original: null }, write, now)
		expect(at(after, 'A2')?.input).toBe('**10/12**')
	})

	test('a bold target with no format still gets the fraction format', () => {
		const before = sheet(cells({ A3: '**old**' }))
		const after = typeIntoSelection(before, 's1', [range], { text: '1 1/2', original: null }, write, now)
		expect(at(after, 'A3')).toMatchObject({ input: '**1.5**', format: { kind: 'custom', code: '# ?/?' } })
	})
})

describe('extending a list (mutant: fewer than three rows accepted, or a differing row ignored)', () => {
	test('the typed cell takes its column’s shared look; a repeated formula is filled in, shifted', () => {
		// (The amounts are no formula, so column B gets nothing until something is typed there.)
		expect(listExtension(reader(list), parseCell('A5')!, 26)).toEqual([
			{ at: { row: 4, col: 0 }, style: bold, format: undefined },
			{ at: { row: 4, col: 2 }, input: '=B5*2', style: undefined, format: undefined }
		])
	})

	test('typed in the amount column: the amount’s format and the formula', () => {
		expect(listExtension(reader(list), parseCell('B5')!, 26)).toEqual([
			{ at: { row: 4, col: 1 }, style: undefined, format: dkk },
			{ at: { row: 4, col: 2 }, input: '=B5*2', style: undefined, format: undefined }
		])
	})

	test('not under a list: two rows only, a gap above, or a cell that already held something', () => {
		const twoRows = list.filter((line) => !line.cell.endsWith('1') && !line.cell.endsWith('2'))
		expect(listExtension(reader(twoRows), parseCell('A5')!, 26)).toEqual([])
		expect(listExtension(reader(list), parseCell('A6')!, 26)).toEqual([])
		expect(listExtension(reader([...list, ...cells({ A5: 'x' })]), parseCell('A5')!, 26)).toEqual([])
	})

	test('a look or formula one of the last three rows lacks is no pattern; nor is a cell that has its own', () => {
		const broken = list.map((line) => (line.cell === 'A3' ? { ...line, style: undefined } : line.cell === 'C3' ? { ...line, input: '=B3*3' } : line))
		expect(listExtension(reader(broken), parseCell('A5')!, 26)).toEqual([])
		const styled = [...list, ...cells({ A5: { style: { italic: true } }, C5: { style: bold } })]
		expect(listExtension(reader(styled), parseCell('A5')!, 26)).toEqual([{ at: { row: 4, col: 2 }, input: '=B5*2', style: undefined, format: undefined }])
	})

	test('a bold column (Ctrl+B writes `**…**`) makes the typed value bold; typed emphasis wins', () => {
		const boldList = cells({ A1: 'Item', A2: '**Pen**', A3: '**Ink**', A4: '**Pad**' })
		const spreadsheet = { sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0 }], cells: boldList, names: [] } as unknown as Spreadsheet
		expect(cellAt(typeIntoList(spreadsheet, 's1', parseCell('A5')!, 'Box', 26), 's1', parseCell('A5')!)?.input).toBe('**Box**')
		expect(cellAt(typeIntoList(spreadsheet, 's1', parseCell('A5')!, '*Box*', 26), 's1', parseCell('A5')!)?.input).toBe('*Box*')
		const mixed = cells({ A1: 'Item', A2: '**Pen**', A3: 'Ink', A4: '**Pad**' })
		const plain = { ...spreadsheet, cells: mixed } as Spreadsheet
		expect(cellAt(typeIntoList(plain, 's1', parseCell('A5')!, 'Box', 26), 's1', parseCell('A5')!)?.input).toBe('Box')
	})

	test('a formula repeated with different spacing or emphasis is still one formula', () => {
		const spaced = list.map((line) => (line.cell === 'C3' ? { ...line, input: '**=B3 * 2**' } : line))
		expect(listExtension(reader(spaced), parseCell('A5')!, 26).at(-1)).toEqual({ at: { row: 4, col: 2 }, input: '=B5*2', style: undefined, format: undefined })
	})

	test('typing into the list saves the input and the extension as one change', () => {
		const spreadsheet: Spreadsheet = { sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0 }], cells: list, names: [] } as unknown as Spreadsheet
		const after = typeIntoList(spreadsheet, 's1', parseCell('A5')!, 'Box', 26)
		expect(cellAt(after, 's1', parseCell('A5')!)).toEqual({ sheet: 's1', cell: 'A5', input: 'Box', style: bold })
		expect(cellAt(after, 's1', parseCell('C5')!)).toEqual({ sheet: 's1', cell: 'C5', input: '=B5*2' })
		// Clearing a cell extends nothing; nor does a formula (a total under the list).
		expect(typeIntoList(spreadsheet, 's1', parseCell('A5')!, '', 26)).toBe(spreadsheet)
		const total = typeIntoList(spreadsheet, 's1', parseCell('B5')!, '=SUM(B2:B4)', 26)
		expect(cellAt(total, 's1', parseCell('B5')!)).toEqual({ sheet: 's1', cell: 'B5', input: '=SUM(B2:B4)' })
		expect(cellAt(total, 's1', parseCell('C5')!)).toBeUndefined()
	})
})
