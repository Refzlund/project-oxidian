import { describe, expect, test } from 'bun:test'
import { boundText } from './editor-binding'

describe('what an editor shows when it binds to its note', () => {
	test('nothing typed beyond the file: the synced text', () => {
		expect(boundText('one\n', 'one\n', 'one\ntwo from elsewhere\n')).toEqual({ text: 'one\ntwo from elsewhere\n', typing: false, clash: false })
	})

	test('typing not saved yet is kept, also when an earlier try to bind found the note not synced', () => {
		// The document was opened from the file, which lacks the typing: it goes into the document, never lost.
		expect(boundText('one\n', 'one\ntyped\n', 'one\n')).toEqual({ text: 'one\ntyped\n', typing: true, clash: false })
		// And the server's change merges with it.
		expect(boundText('one\ntwo\n', 'zero\none\ntwo\n', 'one\ntwo\nthree\n')).toEqual({ text: 'zero\none\ntwo\nthree\n', typing: true, clash: false })
	})

	test('typing the document already holds (saved and read in meanwhile) is not taken twice', () => {
		expect(boundText('one\n', 'one\ntyped\n', 'one\ntyped\n')).toEqual({ text: 'one\ntyped\n', typing: false, clash: false })
	})

	test('typing that clashes with the synced text: the synced text, and the person is told', () => {
		expect(boundText('one\n', 'mine\n', 'theirs\n')).toEqual({ text: 'theirs\n', typing: false, clash: true })
	})
})
