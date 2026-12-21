import { describe, expect, test } from 'bun:test'
import { resolveSnippetText } from './text'

/** 12 December 2026 (a Saturday), 09:05:07 local time. */
const now = new Date(2026, 11, 12, 9, 5, 7)

describe('resolveSnippetText', () => {
	test('{{date}} and {{time}} in their default formats', () => {
		expect(resolveSnippetText('Received {{date}} at {{ time }}', { now })).toBe('Received 2026-12-12 at 09:05')
	})

	test('a format after a colon', () => {
		expect(resolveSnippetText('{{date:D MMMM YYYY}}', { now, locale: 'en' })).toBe('12 December 2026')
		expect(resolveSnippetText('{{time:HH.mm}}', { now })).toBe('09.05')
	})

	test('the PDF’s properties, by name in any case: lists joined, links as their names', () => {
		const properties = { Title: 'Lease', parties: ['[[Ann Smith]]', '[[Bo|Bo Lund]]'], pages: 4 }
		expect(resolveSnippetText('{{title}}: {{Parties}} ({{pages}})', { now, properties })).toBe('Lease: Ann Smith, Bo Lund (4)')
	})

	test('what can’t be worked out is kept as written', () => {
		const properties = { nested: { a: 1 }, empty: null }
		expect(resolveSnippetText('{{missing}} {{nested}} {{empty}} {{title:x}}', { now, properties: { ...properties, title: 'T' } })).toBe(
			'{{missing}} {{nested}} {{empty}} {{title:x}}'
		)
	})
})
