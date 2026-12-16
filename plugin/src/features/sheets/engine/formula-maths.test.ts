/*
	Maths written inside a `=` formula (`=$1+1$`, `=$\frac12$*2`): the grammar reads a `$…$` as one operand
	(`variables/note-syntax/formula-maths.ts`) only where no reading of the formula got past its closing `$`, so
	every formula that worked before reads exactly as it did. These check the operand, its value, and the
	collisions: absolute references, `$name` variables, money, and `$` inside strings and sheet names.
*/

import { describe, expect, test } from 'bun:test'
import { drawnAsMarkdown, shownText } from '../display'
import { cellAt } from '../edit'
import { readXlsx } from '../xlsx-read'
import { writeXlsx } from '../xlsx-write'
import { formulaMathsAt } from '../../variables/note-syntax/formula-maths'
import { formulaMathsSpans } from '../../variables/note-syntax/notations'
import { arrays } from '../../variables/note-syntax/arrays'
import { sourceOf, type Token as NoteToken } from '../../variables/note-syntax/tokens'
import { splitInput } from './input'
import { childNodes, parseFormula, type Node } from './parse'
import { shiftFormula } from './refs'
import { tokenize } from './tokens'
import { Workbook } from './workbook'
import { spreadsheetWith, valueOf, workbookWith } from './workbook-fixture'

/** Every `maths` node of a tree, in written order, as `[latex, start, end]`. */
function mathsNodes(node: Node): [string, number, number][] {
	const own: [string, number, number][] = node.type === 'maths' ? [[node.latex, node.start, node.end]] : []
	return [...own, ...childNodes(node).flatMap(mathsNodes)]
}

/** The maths a formula's tree holds; throws when the formula doesn't parse. */
function parsedMaths(formula: string): [string, number, number][] {
	const parsed = parseFormula(formula)
	if (!parsed.ok) throw new Error(`${formula} did not parse: ${parsed.error.message}`)
	return mathsNodes(parsed.node)
}

/** The maths the editing tokenizer finds in a formula, as `[latex, start, end]`. */
function tokenMaths(formula: string): [string, number, number][] {
	return tokenize(formula, 1).flatMap((token) => (token.kind === 'maths' ? [[token.latex, token.start, token.end] as [string, number, number]] : []))
}

describe('a $…$ formula is an operand of a = formula', () => {
	test.each([
		['=$1+1$', [['1+1', 1, 6]]],
		['=$\\frac12$*2', [['\\frac12', 1, 10]]],
		['=SUM(A1:A3)+$\\sqrt{4}$', [['\\sqrt{4}', 12, 22]]],
		['=$$\\sqrt{9}$$+1', [['\\sqrt{9}', 1, 13]]],
		// A `$` word a variable or money would read is maths when the formula, read without maths, stops at its closing `$`.
		['=$x^2$', [['x^2', 1, 6]]],
		['=$2^{10}$', [['2^{10}', 1, 9]]],
		['=$x^2$ + $y', [['x^2', 1, 6]]],
		// After a reference whose own reading runs past the next `$`: only the second `$…$` is maths.
		['=$A1*2+$x^2$', [['x^2', 7, 12]]]
	] as [string, [string, number, number][]][])('%s', (formula, maths) => {
		expect(parsedMaths(formula)).toEqual(maths)
		// The editing tokenizer splits it the same way, so nothing edits a letter inside it as a reference.
		expect(tokenMaths(formula)).toEqual(maths)
	})

	test.each([
		'=$A$1',
		'=A$1',
		'=$A1',
		'=$A1+$B1',
		'=$A$1+$B$1',
		'=$A1:$B1',
		'=$A$1:$B$5',
		'=SUM($A:$A)',
		'=$1:$5',
		'=$tax*$rate',
		'=$tax',
		'=\\$x*\\$y',
		'=$5',
		'=$5*$ 2',
		'=$5+$.5',
		'=$5+R$ 3',
		'=$a&"$"',
		'="price: $5"&"$"',
		'=LEN("$x$")',
		"=$a+'X$'!A1",
		"=$a+'X$ Y'!A1",
		'=$a*{{$b}}',
		// An array's `}` is read only inside the array: the `$` after it is no closing `$`.
		'=SUM({$A1,$B1})+$C1',
		'=MMULT({1,$a},{2;3})*$A$1',
		'={1,$a}*A1*$b'
	])('%s keeps its reading: no maths in it', (formula) => {
		expect(parsedMaths(formula)).toEqual([])
		expect(tokenMaths(formula)).toEqual([])
	})

	test('Excel has no formula for it: the xlsx holds its value, and a formula reading it stays a formula', () => {
		const spreadsheet = spreadsheetWith({ A1: '=$\\frac12$*2', B1: '=A1+1' })
		const back = readXlsx(writeXlsx(spreadsheet, new Workbook(spreadsheet)).bytes).spreadsheet
		expect(cellAt(back, 's1', { row: 0, col: 0 })?.input).toBe('1')
		expect(cellAt(back, 's1', { row: 0, col: 1 })?.input).toBe('=A1+1')
	})

	test('a reference inside the maths is no reference: moving rows leaves it as written', () => {
		expect(shiftFormula('=$\\frac{A1}{2}$+A1', 1, 0)).toBe('=$\\frac{A1}{2}$+A2')
		expect(shiftFormula('=$A1+$B1', 1, 0)).toBe('=$A2+$B2')
	})

	test('references after an array move as they did: the array is read before any $ is judged', () => {
		expect(shiftFormula('=SUM({$A1,$B1})+$C1', 1, 0)).toBe('=SUM({$A2,$B2})+$C2')
		expect(shiftFormula('=MMULT({1,$a},{2;3})*$A$1', 0, 1)).toBe('=MMULT({1,$a},{2;3})*$A$1')
		expect(shiftFormula('={1,$a}*A1*$b', 1, 0)).toBe('={1,$a}*A2*$b')
	})

	test('the editing tokenizer finds the maths the grammar reads, in every formula that parses', () => {
		// (Seeded, so a failing formula can be found again.)
		let state = 20261216
		const random = () => {
			state = (state * 1103515245 + 12345) % 2147483648
			return state / 2147483648
		}
		const pieces = ['$A1', '$B$1', 'A$1', '$a', '$x', '$', '{', '}', ',', ';', '1', '2', '+', '*', '(', ')', '"$"', '$5', '\\frac12', '^2', 'SUM(', 'x', ' ', "'X$'!A1"]
		let parsed = 0
		let withMaths = 0
		for (let n = 0; n < 12000; n++) {
			const length = 2 + Math.floor(random() * 9)
			const formula = `=${Array.from({ length }, () => pieces[Math.floor(random() * pieces.length)]).join('')}`
			if (!parseFormula(formula).ok) continue
			parsed++
			const maths = parsedMaths(formula)
			if (maths.length) withMaths++
			expect([formula, tokenMaths(formula)]).toEqual([formula, maths])
		}
		// (Enough of them parse, and hold maths, for this to say something.)
		expect(parsed).toBeGreaterThan(300)
		expect(withMaths).toBeGreaterThan(30)
	})

	test.each(['=@A1+$\\frac{A1}{2}$', '=A1#+$\\frac{A1}{2}$', '=[x]+A1+$\\frac{A1}{2}$', '=A1 ¤ $\\frac{A1}{2}$'])(
		'%s is #ERROR!, but moving rows still leaves its maths as written',
		(formula) => {
			expect(parseFormula(formula).ok).toBe(false)
			const moved = shiftFormula(formula, 1, 0)
			expect(moved).toContain('$\\frac{A1}{2}$')
			expect(moved).toContain('A2')
		}
	)

	test('the LaTeX is never rewritten when rows move, whatever stands before it, parsing or not', () => {
		let state = 20261217
		const random = () => {
			state = (state * 1103515245 + 12345) % 2147483648
			return state / 2147483648
		}
		// Anything but a `$`, garbage included, so most of these formulas don't parse.
		const pieces = ['A1', 'B$2', '+', '*', '(', ')', '{', '}', ',', ';', '1', '@', '#', '[x]', ' ¤ ', '"a"', 'SUM(', 'x', ' ', '!', '%', ':']
		const maths = '$\\frac{A1}{2}$'
		let broken = 0
		for (let n = 0; n < 3000; n++) {
			const piece = () => pieces[Math.floor(random() * pieces.length)]
			const before = Array.from({ length: Math.floor(random() * 6) }, piece).join('')
			// (A space before the maths, so its `$` can't close one before it, `B$21$\frac…` reading `$21$` as maths,
			// as a note reads it too; an operator after it, so its closing `$` is one by the note's rule.)
			const after = `+${Array.from({ length: Math.floor(random() * 4) }, piece).join('')}`
			const formula = `=${before} ${maths}${after}`
			if (!parseFormula(formula).ok) broken++
			expect([formula, shiftFormula(formula, 1, 0).includes(maths)]).toEqual([formula, true])
		}
		expect(broken).toBeGreaterThan(1000)
	})
})

describe('the value of a $…$ formula in a = formula', () => {
	test('=$1+1$ is 2, as =1+1 is', () => {
		const book = workbookWith({ A1: '=$1+1$', A2: '=1+1', A3: '=$\\frac{1}{2}$*2', A4: '=$$\\sqrt{9}$$', B1: '1', B2: '2', B3: '3', C1: '=SUM(B1:B3)+$\\sqrt{4}$' })
		expect(valueOf(book, 'A1')).toBe(2)
		expect(valueOf(book, 'A2')).toBe(2)
		expect(valueOf(book, 'A3')).toBe(1)
		expect(valueOf(book, 'A4')).toBe(3)
		expect(valueOf(book, 'C1')).toBe(8)
	})

	test('other cells read it, and it shows its value, not the formula', () => {
		const book = workbookWith({ A1: '=$\\frac12$', B1: '=A1*10' })
		expect(valueOf(book, 'B1')).toBe(5)
		const shown = shownText('=$\\frac12$', 0.5, undefined)
		expect(shown).toEqual({ text: '0.5', written: false })
		expect(drawnAsMarkdown('=$\\frac12$', 0.5, shown)).toBe(false)
	})

	test('its errors and its values without a plain number are the formula’s, as anything in a = formula', () => {
		const book = workbookWith({ A1: '=$x^2$', A2: '=$\\frac10$', A3: '=$5\\,\\mathrm{km}$' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#NAME?', message: "Unknown variable: '$x'." })
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#DIV/0!' })
		expect(valueOf(book, 'A3')).toMatchObject({ kind: 'quantity', value: 5, unit: 'km' })
	})

	test('formulas with $ that worked before give what they gave', () => {
		const book = workbookWith({ A1: '3', B1: '4', C1: '=$A$1+$B$1', C2: '=$A1*$B1', C3: '=$5*2', C4: '=LEN("$x$")', C5: '=$A$1&"$"' })
		expect(valueOf(book, 'C1')).toBe(7)
		expect(valueOf(book, 'C2')).toBe(12)
		expect(valueOf(book, 'C3')).toMatchObject({ kind: 'quantity', value: 10, unit: 'USD' })
		expect(valueOf(book, 'C4')).toBe(3)
		expect(valueOf(book, 'C5')).toBe('3$')
	})
})

describe('how much reading it costs', () => {
	/** A reader that reads any one character but `$`, counting how often it is asked. */
	function countingReader() {
		const reader = {
			asked: 0,
			order: 0,
			read({ text }: { text: string }, at: number): NoteToken | null {
				reader.asked++
				return text[at] === '$' ? null : { kind: 'operator', op: text[at], start: at, end: at + 1 }
			}
		}
		return reader
	}

	test('deciding a $ reads only up to its closing $, however long the formula goes on after it', () => {
		const reader = countingReader()
		const tail = '+1'.repeat(50_000)
		expect(formulaMathsAt(`=$1+1$${tail}`, 1, [reader])).toEqual({ end: 6, latex: '1+1' })
		// `$`, `1`, `+`, `1` and the closing `$`: never the 100,000 characters after it.
		expect(reader.asked).toBeLessThanOrEqual(5)
	})

	test('deciding a $ reads on from the tokens before it without copying them, and leaves them as they were', () => {
		const tokens: NoteToken[] = Array.from({ length: 100_000 }, (_, i) => ({ kind: 'operator', op: '+', start: i, end: i + 1 }))
		let looked = 0
		// (Counts every look at a token already read: copying them would look at all 100,000.)
		const before = new Proxy(tokens, {
			get(target, key, receiver) {
				if (typeof key === 'string' && /^\d+$/.test(key)) looked++
				return Reflect.get(target, key, receiver)
			}
		})
		expect(formulaMathsAt('=$1+1$', 1, [countingReader()], before)).toEqual({ end: 6, latex: '1+1' })
		expect(looked).toBeLessThan(10)
		expect(tokens).toHaveLength(100_000)
	})

	test('an array `{` a look-ahead read and took off again no longer counts as open', () => {
		const reader = arrays.readers?.[0]
		if (!reader) throw new Error('arrays reads nothing')
		const close = sourceOf('}')
		const list: NoteToken[] = [{ kind: 'punctuation', char: '{', start: 0, end: 1 }]
		expect(reader.read(close, 0, list)).not.toBeNull()
		// As `formulaMathsAt` does: the look-ahead's tokens come off, and the reading goes on with others.
		list.length = 0
		list.push({ kind: 'operator', op: '+', start: 0, end: 1 })
		expect(reader.read(close, 0, list)).toBeNull()
	})

	test('the editing tokenizer reads a formula with the grammar once, however often it is tokenized', () => {
		const text = '=$\\frac12$*2+$A1'
		expect(formulaMathsSpans(text, 1)).toBe(formulaMathsSpans(text, 1))
		expect(formulaMathsSpans('=1+2', 1).size).toBe(0)
	})

	test('long cells with many $ stay quick: a calculation of 800 characters, a formula of 6,000', () => {
		const started = performance.now()
		for (const input of [`${'$x$+'.repeat(200)}1 =`, `${'$a+'.repeat(267)} =`, `${'$1+'.repeat(267)}1 =`]) splitInput(input)
		workbookWith({ A1: `=${'$A1+'.repeat(1500)}1`, A2: `=${'$x$+'.repeat(1500)}1` })
		// (About 0.3 s here; reading the rest of the text at every `$` took 2.6 s for one 800-character cell.)
		expect(performance.now() - started).toBeLessThan(2000)
	})

	test('tokenizing a formula of 36,000 characters for the editing tools stays quick, with one $ or 12,000', () => {
		const started = performance.now()
		tokenize(`=${'1+'.repeat(12_000)}$A1`, 1)
		tokenize(`=${'$A1+'.repeat(12_000)}1`, 1)
		// (Arrays: a look-ahead reading a `}` must not make the next `}` count the whole list again.)
		tokenize(`=${'{$a}+'.repeat(12_000)}1`, 1)
		// (Well under a second here; a copy of the tokens read so far at every `$` took 4.2 s for the second alone.)
		expect(performance.now() - started).toBeLessThan(2000)
	})
})
