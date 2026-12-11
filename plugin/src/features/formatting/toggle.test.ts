import { describe, expect, test } from 'bun:test'
import { applyEdits, mapPos, toggleSpan, type Span } from './toggle'

/** Bold spans in a test line (`**…**`, non-greedy). */
const boldSpans = (text: string): Span[] =>
	[...text.matchAll(/\*\*(.*?)\*\*/g)].map((m) => ({
		from: m.index,
		openTo: m.index + 2,
		closeFrom: m.index + 2 + m[1].length,
		to: m.index + m[0].length
	}))

/**
 * Toggles bold on a line written with `|` for the cursor, or `[` `]` around the selection, and returns the
 * result written the same way.
 */
function bold(line: string, typing = false): string {
	const a = line.search(/[|[]/)
	const text = line.replace(/[|[\]]/g, '')
	const b = line.includes('|') ? a : line.indexOf(']') - 1
	const result = toggleSpan(text, boldSpans(text), a, b, '**', '**', typing)
	const out = applyEdits(text, result.edits)
	if (result.cursor !== undefined) return out.slice(0, result.cursor) + '|' + out.slice(result.cursor)
	const from = mapPos(a, result.edits, 1)
	const to = mapPos(b, result.edits, -1)
	return out.slice(0, from) + '[' + out.slice(from, to) + ']' + out.slice(to)
}

describe('no selection', () => {
	test('in plain text: an empty pair to type into', () => {
		expect(bold('one |two')).toBe('one **|**two')
		expect(bold('|')).toBe('**|**')
	})

	test('inside formatted text: removes it from all of it', () => {
		expect(bold('a **bo|ld** b')).toBe('a bo|ld b')
		expect(bold('a **|bold** b')).toBe('a |bold b')
	})

	test('while typing at the end of formatted text: steps out, so typing stops formatting', () => {
		expect(bold('a **bold|** b', true)).toBe('a **bold**| b')
	})

	test('at the edges of formatted text (they look the same with its marks hidden): removes it', () => {
		expect(bold('a **bold|** b')).toBe('a bold| b')
		expect(bold('a **bold**| b')).toBe('a bold| b')
		expect(bold('a |**bold** b')).toBe('a |bold b')
	})

	test('in an empty pair: removes it', () => {
		expect(bold('a **|** b')).toBe('a | b')
	})
})

describe('a selection', () => {
	test('plain text gets formatted', () => {
		expect(bold('one [two] three')).toBe('one **[two]** three')
	})

	test('spaces at its edges stay outside', () => {
		expect(bold('one[ two ]three')).toBe('one[ **two** ]three')
		expect(bold('[   ]')).toBe('[   ]')
	})

	test('joins the formatted text it touches', () => {
		expect(bold('a**b[c**d]e')).toBe('a**b[cd]**e')
		expect(bold('[a **b** c]')).toBe('**[a b c]**')
		expect(bold('**a**[b]')).toBe('**a[b]**')
	})

	test('all formatted: removes the formatting from just that part', () => {
		expect(bold('**ab[cd]ef**')).toBe('**ab**[cd]**ef**')
		expect(bold('**[abcd]ef**')).toBe('[abcd]**ef**')
		expect(bold('**ab[cdef]**')).toBe('**ab**[cdef]')
		expect(bold('[**abc**]')).toBe('[abc]')
		expect(bold('**a** [**b**]')).toBe('**a** [b]')
	})

	test('several formatted stretches, all selected, all lose it', () => {
		expect(bold('[**a** **b**]')).toBe('[a b]')
	})

	test('a split keeps spaces outside the formatting', () => {
		expect(bold('**ab [cd] ef**')).toBe('**ab** [cd] **ef**')
	})

	test('an edge inside a marker counts as the edge of the text', () => {
		expect(bold('*[*ab**] c')).toBe('[ab] c')
	})
})

describe('mapPos', () => {
	const edits = [{ from: 2, to: 2, insert: '**' }]
	test('stays before or after an insertion at the same place', () => {
		expect(mapPos(2, edits, 1)).toBe(4)
		expect(mapPos(2, edits, -1)).toBe(2)
		expect(mapPos(5, edits, -1)).toBe(7)
	})
})
