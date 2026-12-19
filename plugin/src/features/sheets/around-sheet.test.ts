import { describe, expect, test } from 'bun:test'
import { mergeAroundSheet } from './around-sheet'

/** A spreadsheet note: `front` as its properties' lines, a sheet holding `cell`, a values section, then `after`. */
const note = (front: string[], cell: string, after = '', eol = '\n') =>
	['---', ...front, '---', '```oxidian-sheet', '{"type":"oxidian-sheet","version":1}', `{"sheet":"s1","cell":"A1","input":"${cell}"}`, '```', '', '<!-- oxidian-sheet-values -->', cell, '<!-- /oxidian-sheet-values -->', ...(after ? ['', after] : [])].join(eol) + eol

describe('what is around the sheet, merged', () => {
	test('nothing of ours changed around it: theirs as it is, values section and all', () => {
		const base = note(['a: 1'], 'x')
		const theirs = note(['a: 2'], 'y', 'their prose')
		expect(mergeAroundSheet(base, note(["a: 1"], "mine"), theirs)).toEqual({ text: theirs, lost: [], overruled: [] })
	})

	test('a property of ours and a property of theirs, each added at the end: both kept, the sheet block theirs', () => {
		const merged = mergeAroundSheet(note(['a: 1'], 'x'), note(['a: 1', 'mine: 1'], 'x'), note(['a: 1', 'theirs: 1'], 'y'))
		expect(merged.lost).toEqual([])
		expect(merged.text).toContain('a: 1\ntheirs: 1\nmine: 1\n---\n')
		expect(merged.text).toContain('"input":"y"')
		expect(merged.text).not.toContain('oxidian-sheet-values')
	})

	test('the same property changed on both sides: theirs kept, ours named; our other changes kept', () => {
		const base = note(['tags: a', 'done: false'], 'x', 'prose')
		const merged = mergeAroundSheet(base, note(['tags: mine', 'done: true'], 'x', 'prose, and ours'), note(['tags: theirs', 'done: false'], 'x', 'prose'))
		expect(merged.lost).toEqual(['property tags'])
		expect(merged.text).toContain('tags: theirs\ndone: true\n')
		expect(merged.text).toContain('prose, and ours')
	})

	test('a property under it (a list) is one property: its lines go together', () => {
		const base = note(['tags:', '  - a'], 'x')
		const merged = mergeAroundSheet(base, note(['tags:', '  - a', '  - b'], 'x'), note(['tags:', '  - a', 'other: 1'], 'x'))
		expect(merged.lost).toEqual([])
		expect(merged.text).toContain('tags:\n  - a\n  - b\nother: 1\n')
	})

	test('prose changed on both sides in different lines: both kept; in the same line: theirs kept, ours named', () => {
		const base = note([], 'x', 'one\ntwo\nthree')
		const merged = mergeAroundSheet(base, note([], 'x', 'ONE\ntwo\nthree (mine)'), note([], 'x', 'one\ntwo\nthree (theirs)'))
		expect(merged.text).toContain('ONE\ntwo\nthree (theirs)')
		expect(merged.lost).toEqual(['three (mine)'])
	})

	test('lines added at one place on both sides: both kept, theirs first; the same change on both sides is no clash', () => {
		const base = note(['a: 1'], 'x', 'one')
		const merged = mergeAroundSheet(base, note(['a: 2'], 'x', 'one\nmine'), note(['a: 2'], 'x', 'one\ntheirs'))
		expect(merged.lost).toEqual([])
		expect(merged.text).toContain('a: 2\n---\n')
		expect(merged.text).toContain('one\ntheirs\nmine\n')
	})

	test('lines we deleted, one of which they also deleted beside an edit of theirs: our deletions stay', () => {
		const base = note([], 'x', 'one\ntwo\nthree\nfour')
		const merged = mergeAroundSheet(base, note([], 'x', 'one\nfour'), note([], 'x', 'ONE\ntwo\nfour'))
		expect(merged.lost).toEqual([])
		expect(merged.text).toContain('ONE\nfour\n')
		expect(merged.text).not.toContain('two')
	})

	test('the same edit on both sides names nothing lost; a line we add beside a line they edited is kept', () => {
		const base = note([], 'x', 'one\ntwo\nthree')
		const same = mergeAroundSheet(base, note([], 'x', 'one\nTWO\nthree'), note([], 'x', 'one\nTWO\nthree'))
		expect(same.lost).toEqual([])
		const beside = mergeAroundSheet(base, note([], 'x', 'one\ntwo\nours after two\nthree'), note([], 'x', 'one\nTWO\nthree'))
		expect(beside.lost).toEqual([])
		expect(beside.text).toContain('one\nTWO\nours after two\nthree\n')
	})

	test('in these clashes, every line named lost is absent from the result', () => {
		const base = note(['a: 1'], 'x', 'one\ntwo\nthree\nfour')
		const cases = [
			[note(['a: 1'], 'x', 'one\nmine\nthree\nfour'), note(['a: 1'], 'x', 'one\ntheirs\nthree\nfour')],
			[note(['a: 1'], 'x', 'one\nTWO\nthree\nfour (mine)'), note(['a: 1'], 'x', 'one\nTWO\nthree\nfour (theirs)')],
			[note(['a: 1'], 'x', 'one\nshared\nmine only\nfour'), note(['a: 1'], 'x', 'one\nshared\ntheirs only\nfour')]
		]
		for (const [ours, theirs] of cases) {
			const merged = mergeAroundSheet(base, ours, theirs)
			expect(merged.lost.length).toBeGreaterThan(0)
			const lines = merged.text.split('\n').map((line) => line.trim())
			for (const line of merged.lost) expect(lines).not.toContain(line)
		}
	})

	test('a clashing line of ours is named though the same text stands elsewhere in the result', () => {
		const base = note([], 'x', 'one\n- a\ntwo\nthree')
		const merged = mergeAroundSheet(base, note([], 'x', 'one\n- a\n- a\nthree'), note([], 'x', 'one\n- a\ntheirs\nthree'))
		expect(merged.text).toContain('one\n- a\ntheirs\nthree\n')
		expect(merged.lost).toEqual(['- a'])
	})

	test('a line we removed that they changed: their change is kept, and the line named', () => {
		const base = note([], 'x', 'one\ntwo\nthree')
		const merged = mergeAroundSheet(base, note([], 'x', 'one\nthree'), note([], 'x', 'one\nTWO\nthree'))
		expect(merged.text).toContain('one\nTWO\nthree\n')
		expect(merged.overruled).toEqual(['two'])
		expect(merged.lost).toEqual([])
		// (Removed on both sides, or only by us where they left it: nothing to name.)
		expect(mergeAroundSheet(base, note([], 'x', 'one\nthree'), note([], 'x', 'one\nthree\nfour')).overruled).toEqual([])
	})

	test('a frontmatter one side took out whole leaves no empty one behind', () => {
		const base = note(['a: 1'], 'x', 'prose')
		const noFront = (cell: string, after: string) => note([], cell, after).replace('---\n---\n', '')
		const ours = mergeAroundSheet(base, noFront('x', 'prose, ours'), note(['a: 1'], 'y', 'prose'))
		expect(ours.text.startsWith('```oxidian-sheet')).toBe(true)
		expect(ours.text).toContain('prose, ours')
		const theirs = mergeAroundSheet(base, note(['a: 1'], 'x', 'prose, ours'), noFront('y', 'prose'))
		expect(theirs.text.startsWith('```oxidian-sheet')).toBe(true)
	})

	test('an arriving text whose sheet block is unclosed: ours is still merged, nothing named lost', () => {
		const base = note(['a: 1'], 'x')
		const unclosed = '---\na: 1\n---\n```oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n'
		const merged = mergeAroundSheet(base, note(['a: 1', 'b: 2'], 'x'), unclosed)
		expect(merged.lost).toEqual([])
		expect(merged.text).toBe('---\na: 1\nb: 2\n---\n```oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n')
	})

	test('a CRLF note keeps its line endings, with no stray line', () => {
		const base = note(['a: 1'], 'x', 'prose', '\r\n')
		const merged = mergeAroundSheet(base, note(['a: 1', 'b: 2'], 'x', 'prose', '\r\n'), note(['a: 1'], 'y', 'prose', '\r\n'))
		expect(merged.lost).toEqual([])
		expect(merged.text).toContain('---\r\na: 1\r\nb: 2\r\n---\r\n')
		expect(merged.text).not.toMatch(/\r\r|\n\r(?!\n)/)
		expect(merged.text.endsWith('```\r\n\r\nprose\r\n')).toBe(true)
	})
})
