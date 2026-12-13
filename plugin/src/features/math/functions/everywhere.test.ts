/*
	Exact and complex numbers in every place the Math epic's "Works everywhere" table names: a note's
	calculations, assignments and `=` formulas, a drawing's texts, a spreadsheet's cells (fed by the note's
	variables too), a chart, and what a note saves for other notes. How each place then shows, sorts and
	exports a rich value is `math/all-kinds.test.ts`'s; this file checks the values get there.
*/

import { describe, expect, test } from 'bun:test'
import { readCell } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { answerText } from '../../variables/render'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import { formatValue, type Resolver } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { savedVariable } from '../../variables/saved-values'
import { scan } from '../../variables/scan'
import { complex, exact, isRich } from '../value'
import { shownInCell } from '../value-text'

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** Every answer of a note, as shown after its `=`. */
function answers(note: string): (string | null)[] {
	return evaluateNote(scan(note), context).answers.map(answerText)
}

describe('in a note', () => {
	test('calculations, assignments and `=` formulas', () => {
		const note = [
			'**$z = 3 + 4i**',
			'**$half = EXACTLY(1/3 + 1/6)**',
			'(2 + 3i) * (1 - 1i) =',
			'$z * 2 =',
			'IMABS($z) =',
			'$half * 3 =',
			'EXACTLY(2 ^ 100) =',
			'=IMSUM("3+4i", "1-i")',
			'=EXACTLY(1/3)'
		].join('\n')
		// (A formula's complex answer is the same value a calculation's is: rule 21.)
		expect(answers(note)).toEqual([' 5 + 1i', ' 6 + 8i', ' 5', ' 3/2', ' 1267650600228229401496703205376', ' = 4 + 3i', ' = 1/3'])
	})

	test('a plain calculation answers as it always has', () => {
		expect(answers('1/3 + 1/6 =\nFACT(25) =')).toEqual([' 0.5', ' 1.55112100433e+25'])
	})

	test('a complex answer written into the note reads back as the same value; a big integer does inside EXACTLY', () => {
		const assigned = (text: string) => {
			const final = evaluateNote(scan(`**$v = ${text}**`), context).finalValues.get('v')
			return final && 'value' in final ? formatValue(final.value) : final
		}
		for (const text of ['5 + 1i', '-2.5i', '1 - 1e+21i']) expect(assigned(text)).toBe(text)
		// Decimal by default (Math Q5): every digit written stays only where EXACTLY is asked for.
		expect(assigned('1267650600228229401496703205376')).toBe('1.26765060023e+30')
		expect(assigned('EXACTLY(1267650600228229401496703205376)')).toBe('1267650600228229401496703205376')
	})
})

describe('in a drawing', () => {
	test("a text box's calculations and assignments, sharing the note's variables", () => {
		const box = (id: string, y: number, text: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text })
		const note = `**$z = 1 - 1i**\n\n${drawingBlock({ version: 1, elements: [box('a', 0, '(2 + 3i) * $z ='), box('b', 50, 'EXACTLY(1/3 + 1/6) =')] })}\n`
		const found = scan(note)
		const values = drawingValues(found.drawings![0], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')![0])).toBe(' 5 + 1i')
		expect(answerText(values.answers.get('b')![0])).toBe(' 1/2')
	})
})

describe('in a spreadsheet', () => {
	test('`=` formulas answer as a note does: IM functions and EXACTLY as values, a cell showing Sheets’ text', () => {
		const book = workbookWith({ A1: '=IMSUM("3+4i", "1-i")', A2: '=IMABS(A1)', A3: '=EXACTLY(1/3)', A4: '=A3*3', A5: '=EXACTLY(FACT(25))', A6: '=FACT(25)' })
		expect(valueOf(book, 'A1')).toEqual(complex(4, 3))
		expect(shownInCell(valueOf(book, 'A1'), undefined, 'en-US').text).toBe('4+3i')
		expect(valueOf(book, 'A2')).toBe(5)
		expect(shownInCell(valueOf(book, 'A3'), undefined, 'en-US').text).toBe('1/3')
		expect(valueOf(book, 'A4')).toEqual(exact(1n))
		expect(shownInCell(valueOf(book, 'A5'), undefined, 'en-US').text).toBe('15511210043330985984000000')
		expect(valueOf(book, 'A6')).toBe(15511210043330985984000000)
	})

	test("a note's complex and exact variables reach the cells, and the IM functions read them", () => {
		const outside: Record<string, unknown> = { z: complex(3, 4), third: exact(1n, 3n) }
		const book = workbookWith({ A1: '=$z', A2: '=IMABS($z)', A3: '=IMCONJUGATE($z)', A4: '=$third*3' }, { external: { variable: (name) => outside[name] as never, reference: () => null } })
		expect(shownInCell(valueOf(book, 'A1'), undefined, 'en-US').text).toBe('3+4i')
		expect(valueOf(book, 'A2')).toBe(5)
		expect(valueOf(book, 'A3')).toEqual(complex(3, -4))
		expect(valueOf(book, 'A4')).toEqual(exact(1n))
	})

	test('IMSUM reads a range, skipping blank cells', () => {
		const book = workbookWith({ A1: '3+4i', A3: '1-i', B1: '=IMSUM(A1:A3)', B2: '=IMPRODUCT(A1:A3)' })
		expect(valueOf(book, 'B1')).toEqual(complex(4, 3))
		expect(valueOf(book, 'B2')).toEqual(complex(7, 1))
	})
})

describe('in a chart', () => {
	const resolver: Resolver = {
		variable: (name) => (name === 'third' ? { value: exact(1n, 3n) } : name === 'z' ? { value: complex(3, 4) } : { error: 'none' }),
		reference: () => ({ error: 'none' })
	}

	test('an exact value is its number; a complex one is a gap that says why', () => {
		expect(readCell('$third', resolver).value).toBeCloseTo(1 / 3, 15)
		expect(readCell('$z', resolver)).toMatchObject({ value: null, problem: expect.any(String) })
	})
})

describe('saved for other notes', () => {
	test('`variables` holds the plain form, `variables exact` the full one, and another note reads the full one', () => {
		const final = evaluateNote(scan('**$z = 3 + 4i**\n**$big = EXACTLY(2 ^ 100)**\n**$half = EXACTLY(1/2)**'), context).finalValues
		const saved = nextVariables({ variables: undefined, exact: undefined }, final)
		expect(saved?.variables).toEqual({ $z: '3+4i', $big: 1.26765060023e30, $half: 0.5 })
		expect(saved?.exact).toEqual({ $z: '3+4i', $big: '1267650600228229401496703205376', $half: '1/2' })
		const read = savedVariable(saved?.variables?.$big, saved?.exact?.$big)
		expect(isRich(read) && read.kind === 'exact' && read.num).toBe(2n ** 100n)
	})
})
