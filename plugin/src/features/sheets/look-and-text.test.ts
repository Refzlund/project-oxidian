import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { loadSheetCode, SheetDevices, type SheetCode } from '../../testing/sheet-devices'
import { spreadsheetWith } from './engine/workbook-fixture'
import { sheetBlock } from './format'
import { lookAndText, withLookAndText } from './look-and-text'
import type { CellData } from './model'
import { setInput } from './edit'
import { setEmphasis } from './emphasis'
import { insertLines } from './structure'

/** A cell B2 holding `input`, with `more`. */
const b2 = (input: string, more: Partial<CellData> = {}): CellData => ({ sheet: 's1', cell: 'B2', input, ...more })

describe('one cell, its look changed on one side and its text on the other', () => {
	const cases: [string, string, string, string, string | null][] = [
		['bold and a new text', 'five', '**five**', 'six', '**six**'],
		['a second look on a bold cell', '**five**', '**~~five~~**', '**six**', '**~~six~~**'],
		['bold taken off', '**five**', 'five', '**six**', 'six'],
		['bold and a new formula', '=A1+1', '**=A1+1**', '=A1*2*3', '**=A1*2*3**'],
		['a new text holding the marker: written with another', 'five', '*five*', 'a*b', '_a*b_'],
		['a new text no marker of the look can stand round', 'five', '==five==', 'a==b', null],
		['a new text with spaces round it, which bold would lose', 'five', '**five**', ' six ', null],
		['bold taken off by typing the cell anew: no longer only its text', '**five**', '*five*', 'six', null],
		['a bare = in bold is a text, and would be an empty formula without it', '**five**', 'five', '**=**', null],
		['the cell cleared', 'five', '**five**', '', null],
		['both retyped it', 'five', 'six', 'seven', null],
		['both changed its look', 'five', '**five**', '*five*', null]
	]
	for (const [name, was, look, text, both] of cases) {
		test(name, () => {
			expect(lookAndText(b2(was), b2(look), b2(text))).toBe(both)
			// (The same at the other device.)
			expect(lookAndText(b2(was), b2(text), b2(look))).toBe(both)
		})
	}

	test('a new text given with a fill as well: not only its text', () => {
		expect(lookAndText(b2('five'), b2('**five**'), b2('six', { style: { fill: 'red' } }))).toBeNull()
	})
})

describe('whether the cell there is still the same record', () => {
	const cell = (at: string, input: string, more: Partial<CellData> = {}): CellData => {
		const [sheet, address] = at.includes('!') ? at.split('!') : ['s1', at]
		return { sheet, cell: address, input, ...more }
	}
	/** What B2 holds when one side made it bold and the other typed six in it, the typing side having changed `more` as well: null where the two aren't put together. */
	function b2With(before: CellData[], after: CellData[], at = 'B2'): string | null {
		const base = [cell(at, 'five'), ...before]
		const { ours, theirs } = withLookAndText(base, [cell(at, '**five**'), ...before], [cell(at, 'six'), ...after])
		// (Both sides are given the same input, or neither is changed.)
		return ours[0].input === theirs[0].input ? ours[0].input! : null
	}

	test('nothing else changed: put together', () => {
		expect(b2With([cell('D4', 'x')], [cell('D4', 'x')])).toBe('**six**')
	})

	test('another cell of its row or column changed: not; the same row or column of another sheet: put together', () => {
		for (const at of ['D2', 'B4']) {
			expect(b2With([cell(at, 'x')], [cell(at, 'y')])).toBeNull()
			expect(b2With([cell(`s2!${at}`, 'x')], [cell(`s2!${at}`, 'y')])).toBe('**six**')
		}
	})

	test('a cell that only got another fill, or was filled or emptied, counts as changed', () => {
		expect(b2With([cell('D2', 'x')], [cell('D2', 'x', { style: { fill: 'red' } })])).toBeNull()
		// (Mutant: only what the cell has now is looked at.)
		expect(b2With([cell('D2', 'x', { style: { fill: 'red' } })], [cell('D2', 'x')])).toBeNull()
		expect(b2With([], [cell('D2', 'x')])).toBeNull()
		expect(b2With([cell('D2', 'x')], [])).toBeNull()
		// (Its style read anew from the note is no change.)
		expect(b2With([cell('D2', 'x', { style: { fill: 'red' } })], [cell('D2', 'x', { style: { fill: 'red' } })])).toBe('**six**')
	})

	test('a number another program wrote as an input, here or in a cell that changed: merged as before', () => {
		const eight = 8 as unknown as string
		const [base, ours, theirs] = [[cell('B2', '7')], [cell('B2', '9')], [cell('B2', eight)]]
		expect(withLookAndText(base, ours, theirs)).toEqual({ ours, theirs })
		expect(withLookAndText(base, theirs, ours)).toEqual({ ours: theirs, theirs: ours })
		expect(withLookAndText(theirs, base, ours)).toEqual({ ours: base, theirs: ours })
		expect(b2With([cell('D4', eight)], [cell('D4', 'y')])).toBe('**six**')
	})

	test('what stands here now was in another cell that changed: not; in another sheet’s: put together', () => {
		expect(b2With([cell('D4', 'six')], [cell('D4', 'y')])).toBeNull()
		expect(b2With([cell('s2!D4', 'six')], [cell('s2!D4', 'y')])).toBe('**six**')
	})

	test('a formula from another cell is known by the rest of it, whatever it refers to and however it looks', () => {
		for (const [was, now] of [
			['=SUM(A9)', '=SUM(A10)'],
			['=SUM(C:C)', '=SUM(D:D)'],
			['=SUM($c:$d)', '=SUM($d:$e)'],
			['=SUM(7:7)', '=SUM(8:8)'],
			['**=SUM(A9)**', '**=SUM(A10)**']
		]) {
			const base = [cell('B2', now.startsWith('**') ? '**five**' : 'five'), cell('D4', was)]
			const look = [cell('B2', now.startsWith('**') ? 'five' : '**five**'), base[1]]
			const there = (d4: string) => withLookAndText(base, look, [cell('B2', now), cell('D4', d4)]).ours[0].input
			expect([was, there('y')]).toEqual([was, look[0].input])
			// (The premise: with D4 as it was, the two are put together.)
			expect([was, there(was)]).not.toEqual([was, look[0].input])
		}
	})

	test('an address that can’t be read: not', () => {
		expect(b2With([], [], 'nowhere')).toBeNull()
	})
})

describe('on whole devices, live', () => {
	let code: SheetCode
	beforeAll(async () => {
		code = await loadSheetCode()
	})
	afterAll(() => code?.remove())

	test('bold comes in while a new text of the cell waits, with a row just inserted, to be sent: both stay, on their own record', async () => {
		const text = `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: 'name', B1: 'what', A2: 'pen', B2: 'blue', A3: 'ink', B3: 'black', A4: 'cap', B4: 'red' }))}\n`
		const net = new SheetDevices()
		try {
			const one = await net.join(code, 'one', text)
			const two = await net.join(code, 'two', text)
			net.delay = () => 30
			two.apply((s) => insertLines(s, 's1', 'row', 3, 1))
			await net.run(40)
			one.apply((s) => setEmphasis(s, 's1', [{ start: { row: 2, col: 1 }, end: { row: 2, col: 1 } }], 'bold', true))
			two.apply((s) => setInput(s, 's1', { row: 2, col: 1 }, 'green'))
			await net.run(3000)
			for (const device of [one, two]) expect([device.input('A3'), device.input('B3'), device.input('B2'), device.input('B5')]).toEqual(['ink', '**green**', 'blue', 'red'])
		} finally {
			net.close()
		}
	})
})
