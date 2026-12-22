import { describe, expect, test } from 'bun:test'
import { diffLines, DIFF_LINES_MAX, laneParts } from './lane-diff'

const shown = (lines: ReturnType<typeof diffLines>) => lines?.map((l) => `${{ same: ' ', added: '+', removed: '-', gap: '…' }[l.kind]}${l.text}`)

describe('lines', () => {
	test('a changed line: the old one, then the new one, with two around it and the rest folded', () => {
		const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n') + '\n'
		expect(shown(diffLines(before, before.replace('d', 'D')))).toEqual([' a', ' b', ' c', '-d', '+D', ' e', ' f', '…2'])
	})

	test('added at the end, removed at the start, and nothing to nothing', () => {
		expect(shown(diffLines('a\n', 'a\nb\nc'))).toEqual([' a', '+b', '+c'])
		expect(shown(diffLines('a\nb\n', 'b\n'))).toEqual(['-a', ' b'])
		expect(diffLines('', '')).toEqual([])
	})

	test('what it shows gives both texts back (nothing lost, nothing twice)', () => {
		const pairs = [
			['1\n2\n3\n', '2\n3\n4\n'],
			['a\na\nb\n', 'a\nb\na\nb\n'],
			['', 'x\n'],
			['x\ny\n', '']
		]
		for (const [before, after] of pairs) {
			const lines = diffLines(before, after)!
			const side = (kind: 'removed' | 'added') => lines.filter((l) => l.kind === 'same' || l.kind === kind).map((l) => l.text + '\n').join('')
			expect(side('removed')).toBe(before)
			expect(side('added')).toBe(after)
		}
	})

	test('Windows line ends are not shown', () => expect(shown(diffLines('a\r\n', 'b\r\n'))).toEqual(['-a', '+b']))
})

describe("a lane's file", () => {
	test("the folder's own later change isn't shown as if the lane took it back (mutant: comparing with the folder as it is now)", () => {
		const parts = laneParts({ taken: 'one\ntwo\n', base: 'ONE\ntwo\n', lane: 'one\nTWO\n' }, 'Site', false)
		expect(parts).toHaveLength(1)
		expect(shown(parts[0].lines)).toEqual([' one', '-two', '+TWO'])
	})

	test('a clash shows both sides, each from the text they share', () => {
		const parts = laneParts({ taken: 'x\n', base: 'theirs\n', lane: 'mine\n' }, 'Site', true)
		expect(parts.map((p) => [p.title, shown(p.lines)])).toEqual([
			['What the lane changed', ['-x', '+mine']],
			['What changed in Site meanwhile', ['-x', '+theirs']]
		])
	})

	test('deleted in the folder meanwhile, made new, deleted by the lane, and made in both', () => {
		expect(laneParts({ taken: 'x\n', base: null, lane: 'y\n' }, 'Site', true)[1].title).toBe('It was deleted in Site meanwhile')
		expect(shown(laneParts({ taken: null, base: null, lane: 'new\n' }, 'Site', false)[0].lines)).toEqual(['+new'])
		expect(shown(laneParts({ taken: 'x\n', base: 'x\n', lane: null }, 'Site', false)[0].lines)).toEqual(['-x'])
		expect(laneParts({ taken: null, base: 'a\n', lane: 'b\n' }, 'Site', true).map((p) => [p.title, shown(p.lines)])).toEqual([["The lane's, compared with what's in Site", ['-a', '+b']]])
	})

	test("someone the lane isn't for isn't told what it was taken from: the two are compared, and it says so", () => {
		expect(laneParts({ taken: null, base: 'a\nb\n', lane: 'a\nc\n' }, 'Site', false).map((p) => [p.title, shown(p.lines)])).toEqual([["The lane's, compared with what's in Site", [' a', '-b', '+c']]])
	})

	test("no texts (a picture): nothing to show; a very long change isn't drawn", () => {
		expect(laneParts({ taken: null, base: null, lane: null }, 'Site', false)).toEqual([])
		const long = Array.from({ length: DIFF_LINES_MAX + 1 }, (_, i) => `${i}\n`).join('')
		expect(laneParts({ taken: null, base: null, lane: long }, 'Site', false)[0].lines).toBeNull()
	})
})
