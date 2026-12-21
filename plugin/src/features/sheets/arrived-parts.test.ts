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

/*
	──────────────────────────────
	  This person's own change undone past a cell changed elsewhere in part
	──────────────────────────────
	An undo or redo of a step that isn't a structural change puts in a cell changed elsewhere since part by
	part (`cellSinceStep`): each part another device changed since (the input, each style or number-format key, each
	comment thread) as it is now, every other part as the step has it. So this person's typing goes back where another
	device only commented, restyled or formatted the cell, and their bold goes round the value the undo gives back.
	Drawn by hand with two devices, as `arrived-cut-refs.test.ts` draws its own: real sessions whose saves are written
	over their own text, versions meeting as the view takes one in (`mergeSheets`, then loaded).

	→ NOTE: before 0.6.1 such a cell was taken whole: the undo of this person's typing did nothing to it, used the step
	  up and said nothing, on both devices; the redo the same (5a403dc1 and f8122985 alike,
	  `sweep-out/frefs/zz-probe-uncomment-undo.test.ts`; O-arrived-undo-noop).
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

	/**
	 * Arthur types over a cell as the grid does, a key pressed on it (`startEdit` with the text, then Enter): the cell
	 * keeps its emphasis (`keepingEmphasis`). A step of his; Basia takes it in.
	 */
	arthurTypesOver(address: string, text: string) {
		this.arthur.session.select(parseCell(address)!)
		this.arthur.session.startEdit({ text })
		this.arthur.session.commitEdit('enter')
		this.#send(this.arthur, this.basia)
	}

	/**
	 * Arthur opens a cell on its input (F2), which shows its emphasis as Markdown, replaces all of it with `text` and
	 * enters it: written as it stands, so the asterisks he deleted take the emphasis off. A step of his; Basia takes it in.
	 */
	arthurRetypes(address: string, text: string) {
		this.arthur.session.select(parseCell(address)!)
		this.arthur.session.startEdit()
		this.arthur.session.updateEdit(text, text.length)
		this.arthur.session.commitEdit('enter')
		this.#send(this.arthur, this.basia)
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

	/** Both devices show the same note, and Arthur was told nothing. */
	agreeUntold() {
		expect(this.basia.text).toBe(this.arthur.text)
		expect(this.arthur.notices).toEqual([])
	}
}

describe("Arthur's typing undone after Basia changed the cell only in part", () => {
	test('she took a comment off it: his value goes, the comment stays off; the redo brings his value back', () => {
		const pair = new Pair(withT0)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(uncomment('t0'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(threadsAt(pair.arthur, 'B2')).toEqual([])
		expect(pair.arthur.session.history.canUndo).toBe(false)
		pair.agreeUntold()
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		expect(threadsAt(pair.arthur, 'B2')).toEqual([])
		pair.agreeUntold()
	})

	test('she put a comment on it: his value goes, her comment stays', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(comment('B2', 't1'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t1'])
		pair.agreeUntold()
	})

	test('she made it italic: the value before his comes back inside her italic', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes((s) => setEmphasis(s, 's1', range('B2'), 'italic', true))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('*old*')
		pair.agreeUntold()
	})

	test('his own bold undone after she made it italic: his bold goes, her italic stays, mark by mark, untold', () => {
		// (Emphasis is written into the input as Markdown, one part with the typed text (`cellParts`), but merged mark by
		// mark against the cell as his step left it (`inMarksSinceStep`). Before that ruling the two marks were one part,
		// hers, and the cell was left `***old***`, told. Coordinator, Call 2 (a): the step's marks, plus those added
		// since, minus those taken off since.)
		const pair = new Pair(plain)
		pair.arthurDoes(bold('B2'))
		pair.basiaDoes((s) => setEmphasis(s, 's1', range('B2'), 'italic', true))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('*old*')
		pair.agreeUntold()
	})

	test('she made it bold: the value before his comes back inside her bold', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(bold('B2'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**old**')
		pair.agreeUntold()
	})

	test('she underlined it (a style key): his value goes, her underline stays', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(styled('B2', { underline: true }))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(cellAt(pair.arthur, 'B2')?.style).toEqual({ underline: true })
		pair.agreeUntold()
	})

	test("she moved her comment's pin within the cell: his value goes, the pin stays where she put it", () => {
		// (A thread moved on its own cell is a thread moved elsewhere since, as one moved to another cell is: `threadsChanged`.)
		const pinned = sheet([['tag']], [{ sheet: 's1', cell: 'B2', input: 'old', comments: [{ thread: 't0', x: ['left', 3], y: ['top', 4] }] }])
		const repin: Change = (s) => ({
			...s,
			cells: s.cells.map((cell) => (cell.cell === 'B2' ? { ...cell, comments: cell.comments?.map((k) => (k.thread === 't0' ? { ...k, x: ['left', 9] as ['left', number] } : k)) } : cell))
		})
		const pair = new Pair(pinned)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(repin)
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(cellAt(pair.arthur, 'B2')?.comments).toEqual([{ thread: 't0', x: ['left', 9], y: ['top', 4] }])
		pair.agreeUntold()
	})

	test('she underlined it, then commented it, two changes: his value goes, both of hers stay', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(styled('B2', { underline: true }))
		pair.basiaDoes(comment('B2', 't1'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(cellAt(pair.arthur, 'B2')?.style).toEqual({ underline: true })
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t1'])
		pair.agreeUntold()
	})

	test('she gave it a percent format (a format key): his value goes, her format stays', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(formatted('B2', { kind: 'percent' }))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent' })
		pair.agreeUntold()
	})
})

describe("Arthur's own look undone after Basia changed another part of the cell", () => {
	test('his underline undone after she typed over the value: her value stays, his underline goes', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(styled('B2', { underline: true }))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(cellAt(pair.arthur, 'B2')?.style).toBeUndefined()
		pair.agreeUntold()
	})

	test('his percent format undone after she commented the cell: his format goes, her comment stays', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.basiaDoes(comment('B2', 't1'))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toBeUndefined()
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t1'])
		pair.agreeUntold()
	})

	test('style key by key: his underline undone, her italic on the same cell kept', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(styled('B2', { underline: true }))
		pair.basiaDoes(styled('B2', { italic: true }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.style).toEqual({ italic: true })
		pair.agreeUntold()
	})

	// (Was "format key by key: his kind undone, her decimals on the same format kept", `{ kind: 'number', decimals: 1 }`
	// untold: her decimals moved onto a kind she never set them on. Coordinator: F1 (d)+(b), with the clause.)
	test('format, its settings with its kind: his percent undone after she gave it a decimal, her whole format stays, told', () => {
		const pair = new Pair(sheet([['tag']], [{ sheet: 's1', cell: 'B2', input: '0.5', format: { kind: 'number' } }]))
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 1 }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 1 })
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('comments thread by thread: his own thread undone, hers anchored on the same cell since kept', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(comment('B2', 't1'))
		pair.basiaDoes(comment('B2', 't2'))
		pair.undo()
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t2'])
		pair.agreeUntold()
	})
})

describe("a number format's settings go with its kind: where the step's kind isn't the one now, whichever side changed it, a format she changed since stays whole", () => {
	/** What B2 shows on Arthur's device. */
	const shownB2 = (pair: Pair) => pair.arthur.session.shown(1, 1)
	/** What Arthur is told when his undo leaves B2 as it is. */
	const leftB2 = 'Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'

	test("his percent picked over a USD currency, then her decimal, undone (R1's C4): her whole format, no USD of his under her percent, told", () => {
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes(formatted('B2', { kind: 'currency', currency: 'USD', decimals: 2 }))
		pair.arthurDoes(formatted('B2', { kind: 'percent', decimals: 2 }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 3 }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 3 })
		expect(shownB2(pair)).toBe('50.000%')
		expect(pair.arthur.notices).toEqual([leftB2])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test("his More decimals (1 to 2), then her Percent pick, its decimals the same 2, undone (R1's C1): her whole format, not his 1 under her kind, told", () => {
		// (She changed the kind and not the decimals, which her pick set to what they were: the kinds differ, so the whole
		// format is hers. Key by key it would be his 1 under her percent. Coordinator: whichever side changed the kind.)
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes(formatted('B2', { kind: 'number', decimals: 1 }))
		pair.arthurDoes(formatted('B2', { kind: 'number', decimals: 2 }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 2 }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 2 })
		expect(shownB2(pair)).toBe('50.00%')
		expect(pair.arthur.notices).toEqual([leftB2])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('his percent undone after she gave it 3 decimals (R1, F1): her whole format stays, never one with no kind, told', () => {
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 3 }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 3 })
		expect(shownB2(pair)).toBe('50.000%')
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('his value and percent in one step, then her 3 decimals, undone: his old value comes back in her whole format, untold', () => {
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes((s) => formatted('B2', { kind: 'percent' })(typeIn('B2', '0.25')(s)))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 3 }))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('0.5')
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 3 })
		expect(shownB2(pair)).toBe('50.000%')
		// (Not "left as it is": his value went back. The coordinator ruled no notice here.)
		pair.agreeUntold()
	})

	test('his percent redone after she gave the number he undid back to a decimal: her whole format stays, told', () => {
		const pair = new Pair(sheet([['tag']], [{ sheet: 's1', cell: 'B2', input: '0.5', format: { kind: 'number' } }]))
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.undo()
		pair.basiaDoes(formatted('B2', { kind: 'number', decimals: 1 }))
		pair.redo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'number', decimals: 1 })
		expect(shownB2(pair)).toBe('0.5')
		expect(pair.arthur.notices).toEqual(['Your redo left Sheet 1!B2 as it is: it was changed elsewhere after the change was undone.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('the kind the same either way: his decimals undone after she turned grouping off, key by key, untold', () => {
		const pair = new Pair(sheet([['tag']], [{ sheet: 's1', cell: 'B2', input: '1234.5', format: { kind: 'number', decimals: 2 } }]))
		pair.arthurDoes(formatted('B2', { kind: 'number', decimals: 0 }))
		pair.basiaDoes(formatted('B2', { kind: 'number', decimals: 0, grouping: false }))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'number', decimals: 2, grouping: false })
		expect(shownB2(pair)).toBe('1234.50')
		pair.agreeUntold()
	})
})

describe("Arthur's typing redone after Basia changed the cell only in part while it was undone", () => {
	test('she took a comment off it: his value comes back, the comment stays off', () => {
		const pair = new Pair(withT0)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(uncomment('t0'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		expect(threadsAt(pair.arthur, 'B2')).toEqual([])
		pair.agreeUntold()
	})

	test('she put a comment on it: his value comes back, her comment stays', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(comment('B2', 't1'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		expect(threadsAt(pair.arthur, 'B2')).toEqual(['t1'])
		pair.agreeUntold()
	})

	test('she underlined it: his value comes back underlined', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(styled('B2', { underline: true }))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		expect(cellAt(pair.arthur, 'B2')?.style).toEqual({ underline: true })
		pair.agreeUntold()
	})

	test('she made it bold: his value comes back inside her bold', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(bold('B2'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**mine**')
		pair.agreeUntold()
	})
})

describe('a redo after an undo and her change made at the same moment', () => {
	const kinds: [string, string, Change, (made: Device) => void][] = [
		['a comment taken off', withT0, uncomment('t0'), (made) => expect(threadsAt(made, 'B2')).toEqual([])],
		['an underline', plain, styled('B2', { underline: true }), (made) => expect(cellAt(made, 'B2')?.style).toEqual({ underline: true })],
		['a comment put on', plain, comment('B2', 't1'), (made) => expect(threadsAt(made, 'B2')).toEqual(['t1'])]
	]
	for (const [kind, start, theirs, kept] of kinds) {
		for (const order of ['hers lands first', 'his undo lands first'] as const) {
			test(`${kind}, ${order}: the undo gives the value back, and the redo his own again, hers kept`, () => {
				const [arthur, basia] = [device(start), device(start)]
				expect(arthur.session.apply(typeIn('B2', 'mine'))).toBe(true)
				receive(basia, arthur.text, start)
				const shared = arthur.text
				arthur.session.undo()
				expect(basia.session.apply(theirs)).toBe(true)
				// (Each made before the other's arrived: the second to land is merged onto the first, then goes back.)
				if (order === 'hers lands first') {
					receive(arthur, basia.text, shared)
					receive(basia, arthur.text, basia.text)
				} else {
					receive(basia, arthur.text, shared)
					receive(arthur, basia.text, arthur.text)
				}
				expect(inputAt(arthur, 'B2')).toBe('old')
				const agreed = arthur.text
				arthur.session.redo()
				receive(basia, arthur.text, agreed)
				for (const made of [arthur, basia]) {
					expect(inputAt(made, 'B2')).toBe('mine')
					kept(made)
				}
				expect(basia.text).toBe(arthur.text)
				expect(arthur.notices).toEqual([])
			})
		}
	}
})

describe('guards: the undo acts as before', () => {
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

	test('his own value from before the step keeps her bold when his later underline is undone', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.arthurDoes(styled('B2', { underline: true }))
		pair.basiaDoes(bold('B2'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**mine**')
		expect(cellAt(pair.arthur, 'B2')?.style).toBeUndefined()
		pair.agreeUntold()
	})

})

describe('an undo or redo that leaves a cell wholly as it is, because everything it would change there changed elsewhere since: told', () => {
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
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('the redo: she typed over the value his undo gave back, hers stays, and he is told', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.undo()
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(pair.arthur.notices).toEqual(['Your redo left Sheet 1!B2 as it is: it was changed elsewhere after the change was undone.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('the rest of the undo is made: his other cell goes back, only the one she typed over is named', () => {
		const pair = new Pair(twoValues)
		pair.arthurDoes(typeBoth)
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(inputAt(pair.arthur, 'C2')).toBe('old2')
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('several cells: each named, in one notice', () => {
		const pair = new Pair(twoValues)
		pair.arthurDoes(typeBoth)
		pair.basiaDoes((s) => typeIn('C2', 'hers2')(typeIn('B2', 'hers')(s)))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(inputAt(pair.arthur, 'C2')).toBe('hers2')
		expect(pair.arthur.notices).toEqual(['Your undo left 2 cells as they are: they were changed elsewhere after the change was made: Sheet 1!B2; Sheet 1!C2.'])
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

	test('a cell partly put back is not left as it is: his value and underline in one step, she typed over the value, his underline goes, nothing said', () => {
		const pair = new Pair(plain)
		pair.arthurDoes((s) => styled('B2', { underline: true })(typeIn('B2', 'mine')(s)))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		expect(cellAt(pair.arthur, 'B2')?.style).toBeUndefined()
		pair.agreeUntold()
	})
})

describe('the step as last done: a cell its undo or redo left as it is is no part of the step it records, so the next one never names it again', () => {
	/*
		The checked fuzz's premise found these at 47089487 (fr 44, f1o 1, fcc 10 notices; coordinator: class A, the step
		as last done). The first notice is true and stays; the next travel the other way named the cell again after she
		changed it again, though it would only have put back her own earlier value.
	*/
	/** What Arthur's undo is told when it leaves B2 as it is. */
	const undoLeft = 'Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'

	test('his typing undone past hers (told), redone (her value stays), she types again, undone: hers stays, nothing more said (fr 31, f1o 496)', () => {
		const pair = new Pair(plain)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(typeIn('B2', 'hers'))
		pair.undo()
		expect(pair.arthur.notices).toEqual([undoLeft])
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers')
		pair.basiaDoes(typeIn('B2', 'hers again'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('hers again')
		expect(pair.arthur.notices).toEqual([undoLeft])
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
		expect(pair.arthur.notices).toEqual([undoLeft])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})

	test('his percent undone past her decimals (told, her whole format), she adds one more, redone: her format stays, nothing more said (fcc 11)', () => {
		const pair = new Pair(sheet([['tag'], ['', '0.5']]))
		pair.arthurDoes(formatted('B2', { kind: 'percent' }))
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 3 }))
		pair.undo()
		expect(pair.arthur.notices).toEqual([undoLeft])
		pair.basiaDoes(formatted('B2', { kind: 'percent', decimals: 4 }))
		pair.redo()
		expect(cellAt(pair.arthur, 'B2')?.format).toEqual({ kind: 'percent', decimals: 4 })
		expect(pair.arthur.notices).toEqual([undoLeft])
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
		expect(pair.arthur.notices).toEqual([undoLeft])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})
	// (The undo's own side, an undo that gave his old value back recording it for the redo: 'the redo: she typed over
	// the value his undo gave back', above.)
})

describe('an emphasis changed elsewhere since is merged mark by mark against the cell as the change left it: the step\'s marks, plus those added since, minus those taken off since', () => {
	/*
		Coordinator, Call 2 (a). The checked fuzz found the first at 47089487 (fr seed 929): her italic, dropped by his
		writing over it as it stands (a cell opened on its input, its asterisks deleted), then her bold on his value; his
		undo gave her value back bold only, on both devices, unsaid.
	*/
	/** B2 holding her italic `*old*`. */
	const italicOld = sheet([['tag'], ['', '*old*']])
	/** Turns a mark on B2 on, or off. */
	const marked =
		(mark: 'bold' | 'italic', on = true): Change =>
		(s) =>
			setEmphasis(s, 's1', range('B2'), mark, on)

	test('fr 929: her italic dropped by his writing over it, her bold on his value since, his writing undone: her old value bold and italic', () => {
		const pair = new Pair(italicOld)
		pair.arthurDoes(typeIn('B2', 'mine'))
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		pair.basiaDoes(marked('bold'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('***old***')
		pair.agreeUntold()
	})

	test('the same through F2: he opens it on `*old*`, replaces it all with his, she makes it bold, undone: bold and italic', () => {
		const pair = new Pair(italicOld)
		pair.arthurRetypes('B2', 'mine')
		expect(inputAt(pair.arthur, 'B2')).toBe('mine')
		pair.basiaDoes(marked('bold'))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('***old***')
		pair.agreeUntold()
	})

	test('typed over, her italic kept on his value, she takes it off, undone: her old value without it, as she left the look', () => {
		const pair = new Pair(italicOld)
		pair.arthurTypesOver('B2', 'a3')
		expect(inputAt(pair.arthur, 'B2')).toBe('*a3*')
		pair.basiaDoes(marked('italic', false))
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('old')
		pair.agreeUntold()
	})

	test('the redo, against the cell as the undo left it: his F2 retype undone (her italic back), she makes it bold, redone: his value bold, without the italic he took off', () => {
		const pair = new Pair(italicOld)
		pair.arthurRetypes('B2', 'mine')
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('*old*')
		pair.basiaDoes(marked('bold'))
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**mine**')
		pair.agreeUntold()
	})

	test('where the marks come out as they are now, her own markers stay as she wrote them', () => {
		const pair = new Pair(sheet([['tag'], ['', '__old__']]))
		pair.arthurTypesOver('B2', 'a3')
		pair.basiaDoes(marked('italic'))
		const hers = inputAt(pair.arthur, 'B2')
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe(hers.replace('a3', 'old'))
		expect(inputAt(pair.arthur, 'B2')).toContain('__old__')
		pair.agreeUntold()
	})

	test('his italic undone after she took it off and made the cell bold: the marks come out as they are now, so the cell is left as it is, told', () => {
		// (A notice needed where only the marks differ: his undo would have taken his italic off, and she already had. The
		// checked fuzz grades the notices given, never one missing. Review 1-undotruth, L1.)
		const pair = new Pair(plain)
		pair.arthurDoes(marked('italic'))
		pair.basiaDoes((s) => marked('bold')(marked('italic', false)(s)))
		expect(inputAt(pair.arthur, 'B2')).toBe('**old**')
		pair.undo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**old**')
		expect(pair.arthur.notices).toEqual(['Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.'])
		expect(pair.basia.text).toBe(pair.arthur.text)
	})
})

describe('a cell put back part by part is noted as it is now', () => {
	/** Labels tag, qty, note and price; a (qty 7), b (qty 5) and c (qty 2, its note n). */
	const threeRecords = sheet([
		['tag', 'qty', 'note', 'price'],
		['a', '7', '', ''],
		['b', '5', '', ''],
		['c', '2', 'n', '']
	])
	/** Sorts the three records by qty, ascending: c, b, a. */
	const byQty: Change = (s) => {
		const valueOf = (row: number, col: number): CellValue => {
			const input = s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input
			return input === undefined ? '' : Number(input)
		}
		return sortRange(s, 's1', parseRange('A2:D4')!, [{ col: 1, descending: false }], false, valueOf)
	}

	test('his typing undone after she commented it, then his older sort undone: his value never comes back', () => {
		const pair = new Pair(threeRecords)
		pair.arthurDoes(byQty)
		// (The premise: sorted, c's record is in row 2.)
		expect(inputAt(pair.arthur, 'A2')).toBe('c')
		pair.arthurDoes(typeIn('D2', 'mine'))
		pair.basiaDoes(comment('D2', 't1'))
		pair.undo()
		expect(inputAt(pair.arthur, 'D2')).toBe('')
		pair.undo()
		for (const made of [pair.arthur, pair.basia]) {
			expect(inputAt(made, 'A4')).toBe('c')
			expect(threadsAt(made, 'D4')).toEqual(['t1'])
			expect(made.session.spreadsheet.cells.some((cell) => cell.input === 'mine')).toBe(false)
		}
		pair.agreeUntold()
	})
})

describe('a cell he typed into, empty before, that she then made bold', () => {
	test('the undo leaves it empty, unsaid; the redo gives back the cell as it was before the undo, her bold with it', () => {
		const pair = new Pair(emptyB2)
		pair.arthurDoes(typeIn('B2', 'mine'))
		pair.basiaDoes(bold('B2'))
		pair.undo()
		expect(cellAt(pair.arthur, 'B2')).toBeUndefined()
		pair.agreeUntold()
		pair.redo()
		expect(inputAt(pair.arthur, 'B2')).toBe('**mine**')
		pair.agreeUntold()
	})
})

describe('his typing undone and redone around her change, then an older cut or sort he had undone redone: his typing stays', () => {
	// (Every record of what arrived is noted as the step shows it after a part-by-part undo or redo. Noted only where the
	// undo put a cell in, his redone typing kept the record of its undo, and the cut or sort redone, which takes records
	// whole, wrote it back over his typing: review 1-noop, 🔴1.)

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

	test('a cut of other cells redone after her bold: B2 stays his, inside her bold', () => {
		const start = sheet([['tag'], ['', 'old'], [], [], ['', '', '', '', '', '', '', 'x']])
		const pair = redoneAround(start, 'B2', (s) => moveCells(s, 's1', parseRange('H5')!, 's1', parseCell('H6')!), bold('B2'))
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'H6')]).toEqual(['**mine**', 'x'])
		pair.agreeUntold()
	})

	// (Her bold was on the cell the redo empties: it has nothing to go round, as for any step of cells. It went with his
	// typing, `**mine**`, while a redo of a cut took cells through the cut: taken out for 0.6.1, coordinator, 2026-12-22.)
	test('a cut of B2 itself redone after her bold: his typing goes with it, as it was', () => {
		const pair = redoneAround(plain, 'B2', (s) => moveCells(s, 's1', parseRange('B2')!, 's1', parseCell('F2')!), bold('B2'))
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'F2')]).toEqual(['', 'mine'])
		pair.agreeUntold()
	})

	test('a sort of other rows redone after her underline: D2 stays his, underlined', () => {
		const start = sheet([
			['tag', 'qty'],
			['a', '7', '', 'old'],
			['b', '5']
		])
		const byQty: Change = (s) => {
			const valueOf = (row: number, col: number): CellValue => Number(s.cells.find((cell) => cell.cell === `${columnName(col)}${row + 1}`)?.input ?? 0)
			return sortRange(s, 's1', parseRange('A2:B3')!, [{ col: 1, descending: false }], false, valueOf)
		}
		const pair = redoneAround(start, 'D2', byQty, styled('D2', { underline: true }))
		expect([inputAt(pair.arthur, 'D2'), inputAt(pair.arthur, 'A2')]).toEqual(['mine', 'b'])
		expect(cellAt(pair.arthur, 'D2')?.style).toEqual({ underline: true })
		pair.agreeUntold()
	})
})
