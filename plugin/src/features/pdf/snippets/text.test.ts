import { describe, expect, test } from 'bun:test'
import { formatDate, resolveSnippetText } from './text'

/** 12 December 2026 (a Saturday), 09:05:07 local time. */
const now = new Date(2026, 11, 12, 9, 5, 7)

describe('formatDate', () => {
	test('numbers, padded or not', () => {
		expect(formatDate(now, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-12-12 09:05:07')
		expect(formatDate(new Date(2026, 0, 3, 7, 4, 2), 'YY M D H m s')).toBe('26 1 3 7 4 2')
	})

	test('names in the language asked for', () => {
		expect(formatDate(now, 'dddd D MMMM', 'en')).toBe('Saturday 12 December')
		expect(formatDate(now, 'ddd D MMM', 'en')).toBe('Sat 12 Dec')
	})

	test('twelve-hour clocks', () => {
		expect(formatDate(now, 'h:mm a')).toBe('9:05 am')
		expect(formatDate(new Date(2026, 11, 12, 0, 30), 'hh:mm A')).toBe('12:30 AM')
		expect(formatDate(new Date(2026, 11, 12, 13, 0), 'h A')).toBe('1 PM')
	})

	test('[text] is kept as written, and the day of the year as its token', () => {
		expect(formatDate(now, '[Day] D [of] M')).toBe('Day 12 of 12')
		expect(formatDate(now, 'DDDD')).toBe('DDDD')
	})
})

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
