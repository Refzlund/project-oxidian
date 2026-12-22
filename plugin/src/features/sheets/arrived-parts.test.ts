import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { withoutThread, withThreadOn } from './comment-cells'
import { setFormat, setInput, setStyle } from './edit'
import { setEmphasis } from './emphasis'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellData, CellValue, Spreadsheet } from './model'
import { moveCells } from './move'
import type { SheetSession as Session } from './session.svelte'
import { sortRange } from './sort'
import { deleteLines } from './structure'

/*
	──────────────────────────────
	  This person's own change undone past a cell changed elsewhere since
	──────────────────────────────
	An undo or redo of a step that isn't a structural change leaves a cell another device changed since the step whole, as
	it is now, whatever changed of it: typed over, or only commented, styled, formatted or made bold. So this person's own
	change to it stays there too, and they are told which cells (`leftAsTheyAre`); the rest is made. The cells are as in
	0.8.0, which said nothing.
	Drawn by hand with two devices, as `arrived-cut-refs.test.ts` draws its own: real sessions whose saves are written
	over their own text, versions meeting as the view takes one in (`mergeSheets`, then loaded).

	→ NOTE: putting such a cell in part by part, what the other device changed as it is now and the rest the step's, was
	  built for 0.6.1 and taken out before release (coordinator, 2026-12-22).
*/

let runes: CompiledRunes
let SheetSession: typeof Session

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
})

afterAll(() => runes.remove())

/** One person's device: a real session on the note, its text as it last wrote or took it in, what it was told. */
interface Device {
	/** The view's session: its commands, undo and take-in are the product's own. */
	session: Session
	/** The note's block as this device has it: rewritten on every save, replaced by every arrival it takes in. */
	text: string
	/** The notices it showed, in order. */
	notices: string[]
}

/**
 * @description A device that opened the note `text`, its saves written over its own text as a view writes them.
 * @param text - the note's block, format v1
 */
function device(text: string): Device {
	const notices: string[] = []
	const host = { openLink() {}, notify: (message: string) => notices.push(message) }
	const made: Device = { text, notices, session: undefined as unknown as Session }
	made.session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0], (spreadsheet) => {
		made.text = serializeSheet(spreadsheet)
	})
	made.session.load(parseSheet(text), true)
	return made
}

/**
 * @description `to` takes in `text`, a version made from `base`, merged cell by cell with its own and loaded as a view
 * takes in an arrival (`view.ts` `#takeIn`).
 * @param base - the version both `to.text` and `text` were made from
 */
function receive(to: Device, text: string, base: string) {
	const merged = mergeSheets(parseSheet(base), to.session.spreadsheet, parseSheet(text)).spreadsheet
	to.text = serializeSheet(merged)
	to.session.load(merged, false)
}

/**
 * @description The note's block with these rows from A1 on Sheet 1, and any further lines (a cell's own line, written
 * whole).
 * @param rows - each row's inputs from column A ('' for none)
 * @param lines - more lines, as the file writes them
 */
function sheet(rows: readonly (readonly string[])[], lines: readonly CellData[] = []): string {
	return [
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","name":"Sheet 1","order":0}',
		...rows.flatMap((row, r) => row.flatMap((input, c) => (input ? [JSON.stringify({ sheet: 's1', cell: `${columnName(c)}${r + 1}`, input })] : []))),
		...lines.map((line) => JSON.stringify(line))
	].join('\n')
}

/** A tag in A1 and `old` in B2: the value Arthur types over. */
const plain = sheet([['tag'], ['', 'old']])
/** As `plain`, with thread t0 on B2 from before. */
const withT0 = sheet([['tag']], [{ sheet: 's1', cell: 'B2', input: 'old', comments: [{ thread: 't0' }] }])
/** A tag in A1, B2 empty: a cell Arthur types into. */
const emptyB2 = sheet([['tag']])

/** The cell a device shows at an address on Sheet 1, if any. */
const cellAt = (made: Device, address: string) => made.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === address)
/** Its input ('' for none). */
const inputAt = (made: Device, address: string) => cellAt(made, address)?.input ?? ''
/** The threads anchored on it, in order. */
const threadsAt = (made: Device, address: string) => cellAt(made, address)?.comments?.map((comment) => comment.thread) ?? []

/** A change to the spreadsheet, as a command makes it. */
type Change = (spreadsheet: Spreadsheet) => Spreadsheet
const range = (address: string) => [parseRange(address)!]
/** Types `input` into a cell. */
const typeIn = (address: string, input: string): Change => (s) => setInput(s, 's1', parseCell(address)!, input)
/** Anchors a thread on a cell. */
const comment = (address: string, thread: string): Change => (s) => withThreadOn(s, { sheet: 's1', cell: address }, thread)
/** Takes a thread off every cell. */
const uncomment = (thread: string): Change => (s) => withoutThread(s, thread)
/** Makes a cell bold (Markdown round its input: `emphasis.ts`). */
const bold = (address: string): Change => (s) => setEmphasis(s, 's1', range(address), 'bold', true)
/** Sets keys of a cell's style. */
const styled = (address: string, patch: NonNullable<CellData['style']>): Change => (s) => setStyle(s, 's1', range(address), patch)
/** Gives a cell a number format. */
const formatted = (address: string, format: NonNullable<CellData['format']>): Change => (s) => setFormat(s, 's1', range(address), format)

/** Two devices on one note, each change sent at once: Arthur's steps and undos, Basia's changes, as they meet. */
class Pair {
	readonly arthur: Device
	readonly basia: Device
	/** The text both last agreed on: what each next change is made from. */
	#shared: string

	/** @param start - the note's block both open */
	constructor(start: string) {
		this.arthur = device(start)
		this.basia = device(start)
		this.#shared = start
	}

	/** Arthur makes a change, as a step of his; Basia takes it in. */
	arthurDoes(change: Change) {
		expect(this.arthur.session.apply(change)).toBe(true)
		this.#send(this.arthur, this.basia)
	}

	/** Basia makes a change; Arthur takes it in. */
	basiaDoes(change: Change) {
		expect(this.basia.session.apply(change)).toBe(true)
		this.#send(this.basia, this.arthur)
	}

	/** Arthur undoes; Basia takes it in. */
	undo() {
		this.arthur.session.undo()
		this.#send(this.arthur, this.basia)
	}

	/** Arthur redoes; Basia takes it in. */
	redo() {
		this.arthur.session.redo()
		this.#send(this.arthur, this.basia)
	}

	/** `from`'s text goes to `to`. */
	#send(from: Device, to: Device) {
		receive(to, from.text, this.#shared)
		this.#shared = from.text
	}

	/** Both devices show the same note, and Arthur was told these, in order. */
	agreeTold(...told: string[]) {
		expect(this.basia.text).toBe(this.arthur.text)
		expect(this.arthur.notices).toEqual(told)
	}

	/** Both devices show the same note, and Arthur was told nothing. */
	agreeUntold() {
		this.agreeTold()
	}
}

/** What Arthur is told when his undo leaves a cell of Sheet 1 as it is. */
const undoLeft = (at = 'B2') => `Your undo left Sheet 1!${at} as it is: it was also changed elsewhere.`
/** What Arthur is told when his redo leaves a cell of Sheet 1 as it is. */
const redoLeft = (at = 'B2') => `Your redo left Sheet 1!${at} as it is: it was also changed elsewhere.`

describe('a cut to another sheet undone and redone: the values go back to the sheet they came from, and a cell changed elsewhere since stays, told', () => {
	const start = sheet([['tag', 'qty'], ['a', '7'], ['b', '5']]).replace('\n', '\n{"sheet":"s2","name":"Sheet 2","order":1}\n')
	/** Every cell of both sheets under the titles, by its place. */
	const held = (made: Device) => Object.fromEntries(made.session.spreadsheet.cells.filter(({ input, cell }) => input && !/^[AB]1$/.test(cell)).map(({ sheet: on, cell, input }) => [`${on}!${cell}`, input]))
	const onSecond = (address: string, input: string): Change => (s) => setInput(s, 's2', parseCell(address)!, input)
	const tags = { 's1!A2': 'a', 's1!A3': 'b' }
	/** Each: what Basia does after his cut of B2:B3 to C1:C2 of Sheet 2, and what both devices hold after his undo, and after his redo of it. */
	const cases: { label: string; hers?: Change; undone: Record<string, string>; redone: Record<string, string>; left?: string }[] = [
		{ label: 'nothing changed since', undone: { ...tags, 's1!B2': '7', 's1!B3': '5' }, redone: { ...tags, 's2!C1': '7', 's2!C2': '5' } },
		{ label: 'she typed over one he had pasted: hers stays there, and his value is back as well', hers: onSecond('C1', '9'), undone: { ...tags, 's1!B2': '7', 's1!B3': '5', 's2!C1': '9' }, redone: { ...tags, 's2!C1': '9', 's2!C2': '5' }, left: 'Sheet 2!C1' },
		{ label: 'she typed where one had been: hers stays there', hers: typeIn('B2', '9'), undone: { ...tags, 's1!B2': '9', 's1!B3': '5' }, redone: { ...tags, 's1!B2': '9', 's2!C1': '7', 's2!C2': '5' }, left: 'Sheet 1!B2' },
		{ label: 'a formula of hers reading one there: it goes on reading that place', hers: onSecond('E1', '=C1*10'), undone: { ...tags, 's1!B2': '7', 's1!B3': '5', 's2!E1': '=C1*10' }, redone: { ...tags, 's2!C1': '7', 's2!C2': '5', 's2!E1': '=C1*10' } }
	]
	for (const { label, hers, undone, redone, left } of cases) {
		test(label, () => {
			const pair = new Pair(start)
			pair.arthurDoes((s) => moveCells(s, 's1', parseRange('B2:B3')!, 's2', parseCell('C1')!))
			if (hers) pair.basiaDoes(hers)
			pair.undo()
			expect(held(pair.arthur)).toEqual(undone)
			const told = left ? [`Your undo left ${left} as it is: it was also changed elsewhere.`] : []
			pair.agreeTold(...told)
			pair.redo()
			expect(held(pair.arthur)).toEqual(redone)
			pair.agreeTold(...told)
		})
	}
})

describe("a cell Basia changed in part alone since Arthur's step: his undo or redo leaves it whole, his own change there too, told", () => {
	/** A cell holding `0.5` in B2. */
	const half = sheet([['tag'], ['', '0.5']])
	const italic: Change = (s) => setEmphasis(s, 's1', range('B2'), 'italic', true)
	/** Each: Arthur's step, Basia's change after it (or, for a redo, after its undo), and B2 as it stands on both, his step gone to or done again. */
	const cases: { label: string; start: string; his: Change; hers: Change; redo?: true; stands: Partial<CellData> }[] = [
		{ label: 'his value, her comment', start: plain, his: typeIn('B2', 'mine'), hers: comment('B2', 't1'), stands: { input: 'mine', comments: [{ thread: 't1' }] } },
		{ label: 'his value, a comment she took off', start: withT0, his: typeIn('B2', 'mine'), hers: uncomment('t0'), stands: { input: 'mine' } },
		{ label: 'his value, her bold', start: plain, his: typeIn('B2', 'mine'), hers: bold('B2'), stands: { input: '**mine**' } },
		{ label: 'his value in a cell empty before, her bold', start: emptyB2, his: typeIn('B2', 'mine'), hers: bold('B2'), stands: { input: '**mine**' } },
		{ label: 'his value, her underline', start: plain, his: typeIn('B2', 'mine'), hers: styled('B2', { underline: true }), stands: { input: 'mine', style: { underline: true } } },
		{ label: 'his value, her percent format', start: plain, his: typeIn('B2', 'mine'), hers: formatted('B2', { kind: 'percent' }), stands: { input: 'mine', format: { kind: 'percent' } } },
		{ label: 'his underline, her value', start: plain, his: styled('B2', { underline: true }), hers: typeIn('B2', 'hers'), stands: { input: 'hers', style: { underline: true } } },
		{ label: 'his bold, her italic', start: plain, his: bold('B2'), hers: italic, stands: { input: '***old***' } },
		{ label: 'his percent format, her decimals on it', start: half, his: formatted('B2', { kind: 'percent' }), hers: formatted('B2', { kind: 'percent', decimals: 3 }), stands: { input: '0.5', format: { kind: 'percent', decimals: 3 } } },
		{ label: 'his comment, her own beside it', start: plain, his: comment('B2', 't1'), hers: comment('B2', 't2'), stands: { input: 'old', comments: [{ thread: 't1' }, { thread: 't2' }] } },
		{ label: 'his value and underline in one step, her value', start: plain, his: (s) => styled('B2', { underline: true })(typeIn('B2', 'mine')(s)), hers: typeIn('B2', 'hers'), stands: { input: 'hers', style: { underline: true } } },
		{ label: 'redone, his value, her comment', start: plain, his: typeIn('B2', 'mine'), hers: comment('B2', 't1'), redo: true, stands: { input: 'old', comments: [{ thread: 't1' }] } },
		{ label: 'redone, his value, her bold', start: plain, his: typeIn('B2', 'mine'), hers: bold('B2'), redo: true, stands: { input: '**old**' } },
		{ label: 'redone, his underline, her value', start: plain, his: styled('B2', { underline: true }), hers: typeIn('B2', 'hers'), redo: true, stands: { input: 'hers' } }
	]
	for (const { label, start, his, hers, redo, stands } of cases) {
		test(label, () => {
			const pair = new Pair(start)
			pair.arthurDoes(his)
			if (redo) pair.undo()
			pair.basiaDoes(hers)
			if (redo) pair.redo()
			else pair.undo()
			expect(cellAt(pair.arthur, 'B2')).toEqual({ sheet: 's1', cell: 'B2', ...stands })
			pair.agreeTold(redo ? redoLeft() : undoLeft())
		})
	}

	test('two steps of his there, her bold after both: each undo leaves the cell, and each says so', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.arthurDoes(styled('B2', { underline: true }))
		pair.basiaDoes(bold('B2'))
		pair.undo()
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: '**mine**', style: { underline: true } })
		pair.agreeTold(undoLeft(), undoLeft())
	})

	test('the other way again: the redo after that undo changes nothing there, and says nothing', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(comment('B2', 't1'))
		pair.undo()
		pair.redo()
		expect(cellAt(pair.arthur, 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: 'mine', comments: [{ thread: 't1' }] })
		pair.agreeTold(undoLeft())
	})

	for (const order of ['hers lands first', 'his undo lands first'] as const) {
		test(`his undo and her comment made at the same moment, ${order}: his old value back and her comment on it; the redo leaves the cell, told`, () => {
			const [arthur, basia] = [device(plain), device(plain)]
			expect(arthur.session.apply(typeIn('B2', 'mine'))).toBe(true)
			receive(basia, arthur.text, plain)
			const shared = arthur.text
			arthur.session.undo()
			expect(basia.session.apply(comment('B2', 't1'))).toBe(true)
			// (Each made before the other's arrived: the second to land is merged onto the first, then goes back.)
			if (order === 'hers lands first') {
				receive(arthur, basia.text, shared)
				receive(basia, arthur.text, basia.text)
			} else {
				receive(basia, arthur.text, shared)
				receive(arthur, basia.text, arthur.text)
			}
			const agreed = arthur.text
			arthur.session.redo()
			receive(basia, arthur.text, agreed)
			for (const made of [arthur, basia]) expect(cellAt(made, 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: 'old', comments: [{ thread: 't1' }] })
			expect(basia.text).toBe(arthur.text)
			expect(arthur.notices).toEqual([redoLeft()])
		})
	}

	test('his italic, which she took off before making the cell bold: his undo would only have taken it off, so nothing of his is left there, told all the same', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(italic)
		pair.basiaDoes((s) => bold('B2')(setEmphasis(s, 's1', range('B2'), 'italic', false)))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**old**')
		pair.agreeTold(undoLeft())
	})
})

describe('a comment she had on the cell taken off again since', () => {
	/** A percent format on B2, and none. */
	const percent = formatted('B2', { kind: 'percent' })
	const automatic: Change = (s) => setFormat(s, 's1', range('B2'), undefined)

	test('taken off where he had cut the cell to: undone, the cell keeps his format, told though the comment is gone', () => {
		// (Found by the checked fuzz: the note of what she changed at B2 still held the comment she took off F2.)
		const pair = new Pair(plain)
		pair.arthurDoes(percent)
		pair.basiaDoes(comment('B2', 't1'))
		pair.arthurDoes((s) => moveCells(s, 's1', parseRange('B2')!, 's1', parseCell('F2')!))
		pair.basiaDoes(uncomment('t1'))
		pair.undo()
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: 'old', format: { kind: 'percent' } })
		pair.agreeTold(undoLeft('F2'), undoLeft())
	})

	test('she took his format off too: his undo has nothing of his left to take back there, and nothing is said', () => {
		const pair = new Pair(withT0)
		pair.arthurDoes(percent)
		pair.basiaDoes(automatic)
		pair.basiaDoes(uncomment('t0'))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: 'old' })
		pair.agreeUntold()
	})
})

describe('a comment on a cell he cut, gone from where he put it: with its cell it comes back with it, taken off alone it stays off', () => {
	/** Two records, thread t0 on the first one's note in C2. */
	const start = sheet([['tag', 'qty', 'note'], ['a', '7'], ['b', '5', 'm']], [{ sheet: 's1', cell: 'C2', input: 'n', comments: [{ thread: 't0' }] }])
	const without = (address: string): Change => (s) => ({ ...s, cells: s.cells.filter(({ cell }) => cell !== address) })
	const cases: [string, Change, string[]][] = [
		['she clears the cell, the comment with it', without('C7'), ['t0']],
		['she deletes its row, come as text alone', (s) => deleteLines(s, 's1', 'row', 6, 1), ['t0']],
		['she takes the comment off and the value stays', uncomment('t0'), []]
	]
	for (const [label, hers, threads] of cases) {
		test(label, () => {
			const pair = new Pair(start)
			pair.arthurDoes((s) => moveCells(s, 's1', parseRange('C2')!, 's1', parseCell('C7')!))
			expect([inputAt(pair.arthur, 'C7'), threadsAt(pair.arthur, 'C7')]).toEqual(['n', ['t0']])
			pair.basiaDoes(hers)
			pair.undo()
			expect([inputAt(pair.arthur, 'C2'), threadsAt(pair.arthur, 'C2')]).toEqual(['n', threads])
			expect(threadsAt(pair.arthur, 'C7')).toEqual([])
			// (Where the value stood on, she changed that cell since his cut: it stays, told, as ever.)
			if (threads.length) pair.agreeUntold()
			else pair.agreeTold(undoLeft('C7'))
		})
	}

	for (const [label, hers] of cases.slice(0, 2)) {
		test(`a cell that held nothing but the comment: ${label}`, () => {
			const pair = new Pair(sheet([['tag', 'qty'], ['a', '7'], ['b', '5']], [{ sheet: 's1', cell: 'C2', comments: [{ thread: 't0' }] }]))
			pair.arthurDoes((s) => moveCells(s, 's1', parseRange('C2')!, 's1', parseCell('C7')!))
			expect(threadsAt(pair.arthur, 'C7')).toEqual(['t0'])
			pair.basiaDoes(hers)
			pair.undo()
			expect([threadsAt(pair.arthur, 'C2'), cellAt(pair.arthur, 'C7')]).toEqual([['t0'], undefined])
			pair.agreeUntold()
		})
	}
})

describe('guards: the undo of a cell nobody changed since', () => {
	test('nothing arrived: his typing goes', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		pair.agreeUntold()
	})

	test("her comment arrived before his typing: his typing goes, her comment stays as the step had it", () => {
		const pair = new Pair(plain)
		pair.basiaDoes(comment('B2', 't1'))
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t1'])
		pair.agreeUntold()
	})
})

describe('an undo or redo that leaves a cell as it is, because it changed elsewhere since: told', () => {
	/** As `plain`, with `old2` in C2. */
	const twoValues = sheet([['tag'], ['', 'old', 'old2']])
	/** One step of Arthur's typing into B2 and C2 at once, as a paste does. */
	const typeBoth: Change = (s) => typeIn('C2', 'mine2')(typeIn('B2', 'mine')(s))

	test('the undo: she typed over his value, hers stays, and he is told', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(pair.arthur.session.history.canUndo).toBe(false)
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was also changed elsewhere.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('the redo: she typed over the value his undo gave back, hers stays, and he is told', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(pair.arthur.notices).toEqual(['Your redo left Sheet 1!B2 as it is: it was also changed elsewhere.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('the rest of the undo is made: his other cell goes back, only the one she typed over is named', () => {
		const pair = new Pair(twoValues)
		pair.arthurDoes(typeBoth)
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(inputAt(pair.arthur, 'C2')).toBe('old2')
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was also changed elsewhere.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('several cells: each named, in one notice', () => {
		// (A third cell of the row nobody changes: every cell of it changed at once holds his undo back instead, below.)
		const pair = new Pair(sheet([['tag'], ['', 'old', 'old2', 'kept']]))
		pair.arthurDoes(typeBoth)
		pair.basiaDoes((s) => typeIn('C2', 'hers2')(typeIn('B2', 'hers')(s)))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(inputAt(pair.arthur, 'C2')).toBe('hers2')
		expect(pair.arthur.notices).toEqual(['Your undo left 2 cells as they are: they were also changed elsewhere: Sheet 1!B2; Sheet 1!C2.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('every cell of the row at once: it may have moved, so his undo is not made, told', () => {
		const pair = new Pair(twoValues)
		pair.arthurDoes(typeBoth)
		pair.basiaDoes((s) => typeIn('C2', 'hers2')(typeIn('B2', 'hers')(s)))
		expect(pair.arthur.notices).toEqual([])
		pair.undo()
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'C2')]).toEqual(['hers', 'hers2'])
		expect(pair.arthur.notices).toEqual(["your undo wasn't made: every cell of a row of this spreadsheet was changed elsewhere, so its values could end up in the wrong rows."])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('she typed the value from before his back: the undo would change nothing there, nothing said', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(typeIn('B2', 'old'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		pair.agreeUntold()
	})

	test('a cell his step never touched, typed elsewhere since: not named, as the undo never meant to change it', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('F9', 'older step'))
		pair.basiaDoes(typeIn('H5', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'F9')).toBe('')
		expect(inputAt(pair.arthur, 'H5')).toBe('hers')
		pair.agreeUntold()
	})
})

describe('the step as last done: a cell its undo or redo left as it is is no part of the step it records, so the next one never names it again', () => {
	/*
		The checked fuzz's premise found these at 47089487 (fr 44, f1o 1, fcc 10 notices; coordinator: class A, the step
		as last done). The first notice is true and stays; the next travel the other way named the cell again after she
		changed it again, though it would only have put back her own earlier value.
	*/
	test('his typing undone past hers (told), redone (her value stays), she types again, undone: hers stays, nothing more said (fr 31, f1o 496)', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(pair.arthur.notices).toEqual([undoLeft()])
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		pair.basiaDoes(typeIn('B2', 'hers again'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers again')
		expect(pair.arthur.notices).toEqual([undoLeft()])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('his typing undone past hers (told), she types again, redone: hers stays, nothing more said (fr 212)', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		pair.basiaDoes(typeIn('B2', 'hers again'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers again')
		expect(pair.arthur.notices).toEqual([undoLeft()])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('his percent undone past her decimals (told, her whole format), she adds one more, redone: her format stays, nothing more said (fcc 11)', () => {
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 3 }))
		pair.undo()
		expect(pair.arthur.notices).toEqual([undoLeft()])
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 4 }))
		pair.redo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 4 })
		expect(pair.arthur.notices).toEqual([undoLeft()])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('guard: a redo that did make his change there again is part of the step it records: her change since, the undo says so', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(pair.arthur.notices).toEqual([undoLeft()])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})
	// (The undo's own side, an undo that gave his old value back recording it for the redo: 'the redo: she typed over
	// the value his undo gave back', above.)
})

describe('what his undo left there goes with its row through the undo or redo of an older command of his', () => {
	/** Labels tag, qty, note and price; a (qty 7), b (qty 5) and c (qty 2, its note n). */
	const threeRecords = sheet([
		['tag', 'qty', 'note', 'price'],
		['a', '7', '', ''],
		['b', '5', '', ''],
		['c', '2', 'n', '']
	])
	/** Sorts rows by qty, ascending. */
	const byQty =
		(rows: string): Change =>
		(s) => {
			const valueOf = (row: number, col: number): CellValue => {
				const input = s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input
				return input === undefined ? '' : Number(input)
			}
			return sortRange(s, 's1', parseRange(rows)!, [{ col: 1, descending: false }], false, valueOf)
		}

	test('his typing after a sort, commented by her: left by its undo, told, and with its record through the undo of the sort', () => {
		const pair = new Pair(threeRecords)
		pair.arthurDoes(byQty('A2:D4'))
		// (The premise: sorted, c's record is in row 2.)
		expect(inputAt(pair.arthur, 'A2')).toBe('c')
		pair.arthurDoes(typeIn('D2', 'mine'))
		pair.basiaDoes(comment('D2', 't1'))
		pair.undo()
		pair.undo()
		expect([inputAt(pair.arthur, 'A4'), inputAt(pair.arthur, 'D4'), threadsAt(pair.arthur, 'D4')]).toEqual(['c', 'mine', ['t1']])
		expect(inputAt(pair.arthur, 'D2')).toBe('')
		pair.agreeTold(undoLeft('D2'))
	})

	/**
	 * @description Arthur types `mine` at `at`, makes `older` (a cut or a sort) and undoes it; Basia makes `hers`; he
	 * undoes and redoes his typing, then redoes `older`.
	 * @returns the two devices, as they meet after it all
	 */
	function redoneAround(start: string, at: string, older: Change, hers: Change): Pair {
		const pair = new Pair(start)
		pair.arthurDoes(typeIn(at, 'mine'))
		pair.arthurDoes(older)
		pair.undo()
		pair.basiaDoes(hers)
		pair.undo()
		pair.redo()
		pair.redo()
		return pair
	}

	test('his typing undone and redone around her bold, then a cut of other cells he had undone redone: his value stays, bold', () => {
		const start = sheet([['tag'], ['', 'old'], [], [], ['', '', '', '', '', '', '', 'x']])
		const pair = redoneAround(start, 'B2', (s) => moveCells(s, 's1', parseRange('H5')!, 's1', parseCell('H6')!), bold('B2'))
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'H6')]).toEqual(['**mine**', 'x'])
		pair.agreeTold(undoLeft())
	})

	test('the same with a sort of other rows, and her underline', () => {
		const start = sheet([
			['tag', 'qty'],
			['a', '7', '', 'old'],
			['b', '5']
		])
		const pair = redoneAround(start, 'D2', byQty('A2:B3'), styled('D2', { underline: true }))
		expect(inputAt(pair.arthur, 'A2')).toBe('b')
		expect(cellAt(pair.arthur, 'D2')).toEqual({ sheet: 's1', cell: 'D2', input: 'mine', style: { underline: true } })
		pair.agreeTold(undoLeft('D2'))
	})

	test('a cut of the cell itself redone after her bold: his value goes with it as it was, and stays where she made it bold too, told', () => {
		const pair = redoneAround(plain, 'B2', (s) => moveCells(s, 's1', parseRange('B2')!, 's1', parseCell('F2')!), bold('B2'))
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'F2')]).toEqual(['**mine**', 'mine'])
		pair.agreeTold(undoLeft(), redoLeft())
	})
})
