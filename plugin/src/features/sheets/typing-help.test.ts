import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { parseRange } from './address'
import { autoSum } from './autosum'
import { fillTyped } from './commands'
import { cellAt } from './edit'
import type { EditorAssist as Assist } from './editor-assist.svelte'
import { spreadsheetWith } from './engine/workbook-fixture'
import { activeInconsistency, copyNeighbourFormula } from './formula-consistency'
import type { Spreadsheet } from './model'
import type { SheetHost, SheetSession as Session } from './session.svelte'
import { enteredInput } from './typed-entry'

/*
	The typing help on a real `SheetSession` and `EditorAssist` (compiled for bun): what each feature's
	pure module decides, reaching the editor and the saved cells. Each test names the wire it grades.
*/

let runes: CompiledRunes
let SheetSession: typeof Session
let EditorAssist: typeof Assist

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells', 'editor-assist'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
	EditorAssist = (await runes.load<{ EditorAssist: typeof Assist }>('editor-assist')).EditorAssist
})

afterAll(() => runes.remove())

/** A session on `spreadsheet` with `cell` active, and its assist. */
function open(spreadsheet: Spreadsheet, cell: string) {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
	session.load(spreadsheet, true)
	session.select(parseRange(cell)!.start)
	return { session, assist: new EditorAssist(session) }
}

/** Types `text` over the active cell, as a key on the grid starts it, with the caret at its `|` (or its end). */
function type(session: Session, text: string) {
	const caret = text.includes('|') ? text.indexOf('|') : text.length
	session.startEdit({ text: text.replace('|', '') })
	session.updateEdit(text.replace('|', ''), caret)
}

/** A cell's saved input. */
const input = (session: Session, cell: string) => cellAt(session.spreadsheet, 's1', parseRange(cell)!.start)?.input

describe('AutoComplete in the editor (mutant: the completion not noted on the edit, or saved whatever the text)', () => {
	const fruit = spreadsheetWith({ A1: 'Fruit', A2: 'Apple', A3: 'Pear', A4: '12' })

	test('the rest of the entry follows the caret, selected; Enter keeps it in the entry’s case', () => {
		const { session, assist } = open(fruit, 'A5')
		type(session, 'ap')
		assist.autoComplete('insertText')
		expect(session.editing).toMatchObject({ text: 'apple', caret: 2, caretEnd: 5 })
		session.commitEdit()
		expect(input(session, 'A5')).toBe('Apple')
	})

	test('a click away (a save with no key) keeps the entry’s case too', () => {
		const { session, assist } = open(fruit, 'A5')
		type(session, 'pe')
		assist.autoComplete('insertText')
		session.commitEdit(null)
		expect(input(session, 'A5')).toBe('Pear')
	})

	test('typing on replaces it; what was then typed is saved as typed', () => {
		const { session, assist } = open(fruit, 'A5')
		type(session, 'p')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('pear')
		// The next key replaces the selected rest, as a textarea does.
		session.updateEdit('pl', 2)
		assist.autoComplete('insertText')
		expect(session.editing).toMatchObject({ text: 'pl', caret: 2, caretEnd: 2 })
		session.commitEdit()
		expect(input(session, 'A5')).toBe('pl')
	})

	test('text changed since the completion (with no typed character) is saved as it is', () => {
		const { session, assist } = open(fruit, 'A5')
		type(session, 'ap')
		assist.autoComplete('insertText')
		session.updateEdit('apricot', 7)
		session.commitEdit()
		expect(input(session, 'A5')).toBe('apricot')
	})

	test('accepting saves the entry’s input as stored: `\'0045`, `\'{{total}}` and `\'12%` stay text', () => {
		for (const stored of ["'0045", "'{{total}}", "'12%"]) {
			const { session, assist } = open(spreadsheetWith({ A1: stored }), 'A2')
			// (One character: a second `{` would open the `{{` list, which AutoComplete leaves alone.)
			type(session, stored.slice(1, 2))
			assist.autoComplete('insertText')
			expect(session.editing?.text).toBe(stored.slice(1))
			session.commitEdit()
			expect(input(session, 'A2')).toBe(stored)
			expect(session.value(1, 0)).toBe(stored.slice(1))
		}
	})

	test('no completion while a `[[link` or a `{{…` is typed: their own lists show', () => {
		const { session, assist } = open(spreadsheetWith({ A1: '[[Apple]] pie', A2: '{{$x}} more' }), 'A3')
		type(session, '[[Ap')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('[[Ap')
		type(session, '{{$')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('{{$')
	})

	test('a formula giving text is no entry', () => {
		const { session, assist } = open(spreadsheetWith({ A1: '=UPPER("kiwi")', A2: 'Apple' }), 'A3')
		type(session, 'k')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('k')
	})

	test('nothing after a deletion, mid-text, or when only a number would fit', () => {
		const { session, assist } = open(fruit, 'A5')
		type(session, 'a')
		assist.autoComplete('deleteContentBackward')
		expect(session.editing?.text).toBe('a')
		type(session, 'a|x')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('ax')
		type(session, '1')
		assist.autoComplete('insertText')
		expect(session.editing?.text).toBe('1')
	})
})

describe('names and sums in the function list (mutant: entries left out of the list, or ahead of the wrong index)', () => {
	const named = spreadsheetWith({ A1: '$total = 1+2', B1: 'Amount', B2: '2', B3: '3' }, [], [{ name: 'Prices', range: "'Sheet 1'!B2:B3" }])

	test('a named range beside the functions; Down moves from it to the first function', () => {
		const { session, assist } = open(named, 'C1')
		type(session, '=SUM(Pr')
		expect(assist.entries.map((entry) => `${entry.label} ${entry.detail}`)).toEqual(["Prices 'Sheet 1'!B2:B3"])
		expect(assist.chosenEntry?.label).toBe('Prices')
		expect(assist.chosen).toBeNull()
		expect(assist.entries[0].edit).toEqual({ from: 5, to: 7, insert: 'Prices', caret: 11, caretEnd: 11 })
		assist.move(1)
		expect(assist.chosenEntry).toBeNull()
		expect(assist.chosen?.name).toBe(assist.suggestions[0].name)
	})

	test('a named cell after `$`, with its value; none inside a string', () => {
		const { session, assist } = open(named, 'C1')
		type(session, '=$to')
		expect(assist.entries.map((entry) => `${entry.label} ${entry.detail}`)).toEqual(['$total 3'])
		type(session, '="cost $to')
		expect(assist.entries).toEqual([])
		// Written out in full it is no longer offered, so Enter saves instead of choosing it again.
		type(session, '=$total')
		expect(assist.entries).toEqual([])
		type(session, '=$TOTAL')
		expect(assist.entries.map((entry) => entry.label)).toEqual(['$total'])
	})

	test('a bare `=` under a column of numbers offers its SUM, AVERAGE and COUNT', () => {
		const { session, assist } = open(named, 'B4')
		type(session, '=')
		expect(assist.entries.map((entry) => `${entry.label} ${entry.detail}`)).toEqual(['SUM(B2:B3) 5', 'AVERAGE(B2:B3) 2.5', 'COUNT(B2:B3) 2'])
		expect(assist.entries[0].edit).toEqual({ from: 0, to: 1, insert: '=SUM(B2:B3)', caret: 11, caretEnd: 11 })
		// Up and Down keep picking cells under a bare `=`, as before the offer existed.
		expect(assist.takesArrows).toBe(false)
		type(session, '=S')
		expect(assist.takesArrows).toBe(true)
		expect(assist.entries).toEqual([])
	})
})

describe('AutoSum (mutant: the range not left picked)', () => {
	test('Alt+= types `=SUM(…)` with the numbers above picked; a pick replaces them; Enter saves', () => {
		const { session } = open(spreadsheetWith({ B1: 'Amount', B2: '2', B3: '3' }), 'B4')
		autoSum(session)
		expect(session.editing).toMatchObject({ text: '=SUM(B2:B3)', caret: 10, picked: { start: 5, end: 10 } })
		expect(session.editing?.point).toEqual({ sheetId: 's1', anchor: { row: 1, col: 1 }, focus: { row: 2, col: 1 } })
		session.pick(parseRange('B3')!.start)
		expect(session.editing?.text).toBe('=SUM(B3)')
		session.commitEdit()
		expect(input(session, 'B4')).toBe('=SUM(B3)')
	})
})

describe('saving typed values (mutant: the date word or the list extension not wired into commitEdit)', () => {
	test('`@today` is saved as today’s date; a bare `Today` label stays text', () => {
		const { session } = open(spreadsheetWith({}), 'A1')
		type(session, '@today')
		// (Either side of the save, so a run across midnight still passes.)
		const today = () => enteredInput({ text: '@today', original: null }, undefined).text
		const before = today()
		session.commitEdit()
		expect([before, today()]).toContain(input(session, 'A1') as string)
		type(session, 'Today')
		session.commitEdit()
		expect(input(session, 'A2')).toBe('Today')
	})

	test('Ctrl+Enter: a target formatted as text keeps what was typed, the others take the date', () => {
		const sheet = spreadsheetWith({})
		sheet.cells.push({ sheet: 's1', cell: 'A2', format: { kind: 'text' } })
		const { session } = open(sheet, 'A1')
		session.selection = { ...session.selection, ranges: [parseRange('A1:A3')!] }
		type(session, '10/12')
		session.commitToSelection(fillTyped)
		expect(input(session, 'A2')).toBe('10/12')
		expect(input(session, 'A3')).toMatch(/^\d{4}-12-10$/)
	})

	test('with an accepted Flash Fill preview, the example is saved as typed', () => {
		const { session } = open(spreadsheetWith({}), 'A1')
		type(session, '10/12')
		session.commitEdit('enter', (s) => s)
		expect(input(session, 'A1')).toBe('10/12')
	})

	test('an old `today` text cell opened and saved unchanged stays text (F2, Enter)', () => {
		const { session } = open(spreadsheetWith({ A1: 'today' }), 'A1')
		session.startEdit()
		session.commitEdit()
		expect(input(session, 'A1')).toBe('today')
	})

	test('`1 1/2` typed is saved as 1.5 with a fraction format; `10/12` as a date', () => {
		const { session } = open(spreadsheetWith({}), 'A1')
		type(session, '1 1/2')
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', parseRange('A1')!.start)).toEqual({ sheet: 's1', cell: 'A1', input: '1.5', format: { kind: 'custom', code: '# ?/?' } })
		expect(session.shown(0, 0)).toBe('1 1/2')
		session.undo()
		expect(cellAt(session.spreadsheet, 's1', parseRange('A1')!.start)).toBeUndefined()
		type(session, '10/12')
		session.commitEdit()
		// (Undo put the selection back on A1.)
		expect(input(session, 'A1')).toMatch(/^\d{4}-12-10$/)
		expect(input(session, 'A1')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
	})

	test('a row typed under a list takes its formula; one undo takes both back', () => {
		const { session } = open(spreadsheetWith({ A1: 'Item', B1: 'Twice', A2: 'a', B2: '=LEN(A2)*2', A3: 'b', B3: '=LEN(A3)*2', A4: 'c', B4: '=LEN(A4)*2' }), 'A5')
		type(session, 'dd')
		session.commitEdit()
		expect(input(session, 'B5')).toBe('=LEN(A5)*2')
		expect(session.value(4, 1)).toBe(4)
		session.undo()
		expect(input(session, 'A5')).toBeUndefined()
		expect(input(session, 'B5')).toBeUndefined()
	})
})

describe('the inconsistent-formula fix (mutant: the fix written somewhere other than the active cell)', () => {
	test('"Copy formula from above" gives the active cell its neighbours’ formula, in one undo step', () => {
		const { session } = open(spreadsheetWith({ A1: '1', A2: '2', A3: '3', C1: '=A1*2', C2: '=A2*5', C3: '=A3*2' }), 'C2')
		expect(activeInconsistency(session)?.from).toBe('above')
		copyNeighbourFormula(session)
		expect(input(session, 'C2')).toBe('=A2*2')
		expect(activeInconsistency(session)).toBeNull()
		session.undo()
		expect(input(session, 'C2')).toBe('=A2*5')
	})

	test('a bold cell stays bold when it takes the formula', () => {
		const { session } = open(spreadsheetWith({ A1: '1', A2: '2', A3: '3', C1: '=A1*2', C2: '**=A2*5**', C3: '=A3*2' }), 'C2')
		copyNeighbourFormula(session)
		expect(input(session, 'C2')).toBe('**=A2*2**')
	})
})
