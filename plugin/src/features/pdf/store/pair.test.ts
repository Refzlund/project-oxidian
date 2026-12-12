import { expect, test } from 'bun:test'
import { partnerMove } from './pair'

test('a moved PDF takes its note to the note’s name for the new path', () => {
	expect(partnerMove({ path: 'Read/Paper v2.pdf', extension: 'pdf' }, 'Inbox/Paper.pdf')).toEqual({ from: 'Inbox/Paper.pdf.annotations.md', to: 'Read/Paper v2.pdf.annotations.md' })
})

test('a moved note takes its PDF along; renamed away from a companion name, it has left its PDF', () => {
	expect(partnerMove({ path: 'Read/Paper.pdf.annotations.md', extension: 'md' }, 'Inbox/Paper.pdf.annotations.md')).toEqual({ from: 'Inbox/Paper.pdf', to: 'Read/Paper.pdf' })
	expect(partnerMove({ path: 'Inbox/My notes.md', extension: 'md' }, 'Inbox/Paper.pdf.annotations.md')).toBeNull()
	expect(partnerMove({ path: 'Inbox/Other.md', extension: 'md' }, 'Inbox/Some.md')).toBeNull()
})

test('following a move stops by itself: the second event finds its partner already in place', () => {
	// The PDF moved; its note follows; the note's move then points back at the PDF where it already is.
	const first = partnerMove({ path: 'B/Paper.pdf', extension: 'pdf' }, 'A/Paper.pdf')!
	const second = partnerMove({ path: first.to, extension: 'md' }, first.from)!
	expect(second).toEqual({ from: 'A/Paper.pdf', to: 'B/Paper.pdf' })
	// (`from` no longer exists then, so nothing moves.)
})
