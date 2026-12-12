import { expect, test } from 'bun:test'
import type { Thread } from '@oxidian/comments/fold'
import { isUnread, newestAt, relativeTime } from './when'

const now = Date.parse('2026-12-12T12:00:00Z')

test('relative times, in English', () => {
	expect(relativeTime('2026-12-12T11:59:40Z', now, 'en')).toBe('now')
	expect(relativeTime('2026-12-12T11:40:00Z', now, 'en')).toBe('20 minutes ago')
	expect(relativeTime('2026-12-12T11:00:00Z', now, 'en')).toBe('1 hour ago')
	expect(relativeTime('2026-12-11T12:00:00Z', now, 'en')).toBe('yesterday')
	expect(relativeTime('2026-12-01T12:00:00Z', now, 'en')).toBe('last week')
	expect(relativeTime('not a time', now, 'en')).toBe('')
})

const thread = (messages: [string, string][]): Thread => ({
	id: 't',
	by: messages[0][0],
	name: '',
	at: messages[0][1],
	resolved: false,
	messages: messages.map(([by, at], n) => ({ id: `m${n}`, type: 'message', thread: 't', by, name: by, at, text: '' }))
})

test("unread: someone else's message newer than the last one seen; never your own", () => {
	const t = thread([['me', '2026-12-12T10:00:00Z'], ['dev', '2026-12-12T11:00:00Z']])
	expect(isUnread(t, undefined, 'me')).toBe(true)
	expect(isUnread(t, '2026-12-12T10:00:00Z', 'me')).toBe(true)
	expect(isUnread(t, newestAt(t), 'me')).toBe(false)
	expect(isUnread(thread([['me', '2026-12-12T10:00:00Z']]), undefined, 'me')).toBe(false)
})
