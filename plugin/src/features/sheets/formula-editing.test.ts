import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { canPoint, colorSegments, coloredRanges, completeFunction, finishFormula, insertReference, nameAtCaret, referenceText } from './formula-editing'

describe('pointing at cells while typing a formula', () => {
	test('on after something a reference can follow, off elsewhere', () => {
		expect(canPoint('=', 1)).toBe(true)
		expect(canPoint('=SUM(', 5)).toBe(true)
		expect(canPoint('=A1+ ', 5)).toBe(true)
		expect(canPoint('=A1', 3)).toBe(false)
		expect(canPoint('=12', 3)).toBe(false)
		expect(canPoint('hello', 5)).toBe(false)
		expect(canPoint('$total =', 8)).toBe(true)
	})

	test('a picked reference is replaced by the next pick', () => {
		const first = insertReference('=SUM(', 5, null, 'A1')
		expect(first).toEqual({ text: '=SUM(A1', caret: 7, picked: { start: 5, end: 7 } })
		expect(canPoint(first.text, first.caret, first.picked)).toBe(true)
		expect(insertReference(first.text, first.caret, first.picked, 'A1:A4').text).toBe('=SUM(A1:A4')
	})

	test('references from another sheet name it', () => {
		expect(referenceText(parseRange('B2:C3')!, 'Sheet 2')).toBe("'Sheet 2'!B2:C3")
		expect(referenceText(parseRange('B2')!, null)).toBe('B2')
	})
})

describe('autocomplete', () => {
	test('a function name being typed, not a reference, variable or string', () => {
		expect(nameAtCaret('=SU', 3)).toEqual({ prefix: 'SU', start: 1 })
		expect(nameAtCaret('=A1+ro', 6)).toEqual({ prefix: 'ro', start: 4 })
		expect(nameAtCaret('=$tot', 5)).toBeNull()
		expect(nameAtCaret('="SU', 4)).toBeNull()
		expect(nameAtCaret('SU', 2)).toBeNull()
	})

	test('choosing a function opens its brackets', () => {
		expect(completeFunction('=1+su', 5, 'SUM')).toEqual({ text: '=1+SUM(', caret: 7 })
		expect(completeFunction('=su(A1)', 3, 'SUM')).toEqual({ text: '=SUM(A1)', caret: 5 })
		// The caret mid-name: the rest of the name goes too.
		expect(completeFunction('=SUM(A1)', 3, 'SUM')).toEqual({ text: '=SUM(A1)', caret: 5 })
		expect(completeFunction('=1+SUM', 5, 'SUMIF')).toEqual({ text: '=1+SUMIF(', caret: 9 })
	})
})

describe('colouring and finishing', () => {
	test('each reference gets a colour; the same one typed twice keeps it', () => {
		const ranges = coloredRanges("=A1+B2:B4+a1+'Sheet 2'!C1")
		expect(ranges.map((r) => r.color)).toEqual(['blue', 'red', 'blue', 'yellow'])
		expect(ranges[3].sheet).toBe('Sheet 2')
	})

	test('a finished formula is upper-cased and its brackets closed', () => {
		expect(finishFormula('=sum(a1:a3')).toBe('=SUM(A1:A3)')
		expect(finishFormula('=if(a1>1; "yes"; round(2.5')).toBe('=IF(A1>1, "yes", ROUND(2.5))')
		expect(finishFormula('plain text (')).toBe('plain text (')
	})
})

test('a formula splits into coloured references and plain text', () => {
	expect(colorSegments('=A1+2')).toEqual([{ text: '=' }, { text: 'A1', color: 'blue' }, { text: '+2' }])
	expect(colorSegments('plain')).toEqual([{ text: 'plain' }])
})
