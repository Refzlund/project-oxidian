import { describe, expect, test } from 'bun:test'
import { matchPaths } from './path-suggest'

describe('folder and note suggestions', () => {
	const paths = ['Notes', 'Oxidian/Snippets', 'Snippets old', 'Archive/My snippets', 'Oxidian/Snippets/Signature.md', 'oxidian']

	test('names starting with what was typed come first, then paths holding it, ignoring capitals', () => {
		expect(matchPaths(paths, 'snip')).toEqual(['Oxidian/Snippets', 'Snippets old', 'Archive/My snippets', 'Oxidian/Snippets/Signature.md'])
		expect(matchPaths(paths, 'SIG')).toEqual(['Oxidian/Snippets/Signature.md'])
	})

	test('nothing typed suggests everything, in path order', () => {
		expect(matchPaths(paths, '  ')).toEqual(['Archive/My snippets', 'Notes', 'oxidian', 'Oxidian/Snippets', 'Oxidian/Snippets/Signature.md', 'Snippets old'])
	})

	test('nothing matching suggests nothing', () => {
		expect(matchPaths(paths, 'zzz')).toEqual([])
	})
})
