import { describe, expect, test } from 'bun:test'
import { findRun, pairBraces, type PageBrace } from './page-braces'
import { scan } from './scan'

/** A `{{…}}` as the page shows it: its text, and whether it is all in one text node (otherwise split by italics). */
const shown = (raw: string, whole = true) => ({ raw, whole }) as PageBrace

describe('findRun', () => {
	test('finds the run that reads the same, whole and split braces alike, past a false start', () => {
		const note = scan('{{=xyz}} | {{=xyz}} {{=x*y*z}} {{=1}}').references
		// The page shows `=x*y*z` split by italics: `{{=x<em>y</em>z}}` reads `=xyz`.
		const page = [shown('=xyz'), shown('=xyz', false), shown('=1')]
		expect(findRun(page, note, 0)).toBe(1)
		expect(pairBraces(page, note.slice(1, 4))).toEqual(note.slice(1, 4))
	})

	test('from a given place on, and -1 when nowhere', () => {
		const note = scan('{{=1}} {{=2}} {{=1}} {{=2}}').references
		expect(findRun([shown('=1'), shown('=2')], note, 1)).toBe(2)
		expect(findRun([shown('=2'), shown('=2')], note, 0)).toBe(-1)
	})

	test('takes linear time on a run that almost matches everywhere', () => {
		const note = scan(`${'{{=1}} '.repeat(20000)}{{=2}}`).references
		const page = [...Array.from({ length: 5000 }, () => shown('=1')), shown('=2')]
		const started = performance.now()
		expect(findRun(page, note, 0)).toBe(15000)
		expect(performance.now() - started).toBeLessThan(500)
	})
})
