import { describe, expect, test } from 'bun:test'
import { plainBreaks, withBreaksOf } from './line-breaks'

describe('a text written in the place of another keeps its line breaks', () => {
	test('a line that is there keeps its own; a new one, or a changed one, gets that of the line before it', () => {
		expect(withBreaksOf('a\r\nb\nc\r\n', 'a\nb\nnew\n')).toBe('a\r\nb\nnew\n')
		expect(withBreaksOf('a\nb\r\nc\n', 'new\nb\nc\nend')).toBe('new\nb\r\nc\nend')
	})

	test('all of one kind: as they are; a line with no break yet: \\n', () => {
		expect(withBreaksOf('a\r\nb\r\n', '\nb\nnew')).toBe('\r\nb\r\nnew')
		for (const there of ['a\nb\n', 'a', '']) expect(withBreaksOf(there, 'a\nnew\n')).toBe('a\nnew\n')
	})

	test('a block with other line breaks than the note around it stays of one kind', () => {
		const note = (shape: string, last: string) => `---\r\noxidian-drawing: true\r\n---\r\n\r\n\`\`\`oxidian-drawing\n{"id":"a"}\n${shape}\n\`\`\`${last}`
		expect(withBreaksOf(note('{"id":"b"}', '\r\n'), plainBreaks(note('{"id":"b","x":1}\n{"id":"c"}', '\r\n')))).toBe(
			note('{"id":"b","x":1}\n{"id":"c"}', '\r\n')
		)
	})

	test('a line break first of all counts', () => {
		expect(withBreaksOf('\nb\r\n', '\nb\nnew\n')).toBe('\nb\r\nnew\r\n')
	})
})
