import { describe, expect, test } from 'bun:test'
import { mergeAroundSheet } from './around-sheet'

/** A spreadsheet note: `front` as its properties' lines, a sheet holding `cell`, a values section, then `after`. */
const note = (front: string[], cell: string, after = '', eol = '\n') =>
	['---', ...front, '---', '```oxidian-sheet', '{"type":"oxidian-sheet","version":1}', `{"sheet":"s1","cell":"A1","input":"${cell}"}`, '```', '', '<!-- oxidian-sheet-values -->', cell, '<!-- /oxidian-sheet-values -->', ...(after ? ['', after] : [])].join(eol) + eol

describe('what is around the sheet, merged', () => {
	test('nothing of ours changed around it: theirs as it is, values section and all', () => {
		const base = note(['a: 1'], 'x')
		const theirs = note(['a: 2'], 'y', 'their prose')
		expect(mergeAroundSheet(base, note(['a: 1'], 'mine'), theirs)).toEqual({ text: theirs, lost: [] })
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
