import { expect, test } from 'bun:test'
import type { Thread } from '@oxidian/comments/fold'
import type { MessageLine } from '@oxidian/comments/lines'
import { formatMention } from '@oxidian/comments/mentions'
import { fileTitle, inboxItems, mentionsToAnnounce, searchInbox, unreadCount, type IndexedFile } from './inbox'

/*
	The inbox's pure core: which threads are the user's, their order, unread counting, search, and which fresh
	messages deserve a notice. `me` is the user's person id throughout.
*/

let counter = 0
/** A message by `by` at minute `minute` of one day. */
const message = (thread: string, by: string, minute: number, text = 'Hello'): MessageLine => ({
	id: `m${++counter}`,
	type: 'message',
	thread,
	by,
	name: by.toUpperCase(),
	at: `2026-12-12T10:${String(minute).padStart(2, '0')}:00Z`,
	text
})
/** A thread started by its first message's author. */
const thread = (id: string, messages: MessageLine[], resolved = false): Thread => ({ id, by: messages[0].by, name: messages[0].name, at: messages[0].at, resolved, messages })
const mention = (who = 'me') => `look ${formatMention('Arthur', who)}`
const ids = (files: IndexedFile[], me = 'me') => inboxItems(files, me).map((item) => `${item.thread.id}:${item.why}`)

test('a thread where someone else mentions me is in the inbox', () => {
	expect(ids([{ path: 'A.md', threads: [thread('t1', [message('t1', 'dev', 1, mention())])] }])).toEqual(['t1:mention'])
})

test('a mention of someone else, or my own mention of myself, is not', () => {
	expect(ids([{ path: 'A.md', threads: [thread('t1', [message('t1', 'dev', 1, mention('ana'))]), thread('t2', [message('t2', 'me', 2, mention())])] }])).toEqual([])
})

test('a reply after I joined lists the thread; a thread I never wrote in does not', () => {
	const files = [
		{
			path: 'A.md',
			threads: [
				thread('mine', [message('mine', 'me', 1), message('mine', 'dev', 2)]),
				thread('joined', [message('joined', 'dev', 3), message('joined', 'me', 4), message('joined', 'ana', 5)]),
				thread('before', [message('before', 'dev', 6), message('before', 'me', 7)]),
				thread('alone', [message('alone', 'me', 8)]),
				thread('others', [message('others', 'dev', 9), message('others', 'ana', 10)])
			]
		}
	]
	expect(ids(files)).toEqual(['joined:reply', 'mine:reply'])
})

test('a thread stays listed after I answer the reply', () => {
	const answered = thread('t1', [message('t1', 'me', 1), message('t1', 'dev', 2), message('t1', 'me', 3)])
	expect(ids([{ path: 'A.md', threads: [answered] }])).toEqual(['t1:reply'])
})

test('a mention wins over a reply', () => {
	const both = thread('t1', [message('t1', 'me', 1), message('t1', 'dev', 2, mention())])
	expect(ids([{ path: 'A.md', threads: [both] }])).toEqual(['t1:mention'])
})

test('newest activity first, across files', () => {
	const files = [
		{ path: 'A.md', threads: [thread('old', [message('old', 'dev', 1, mention())])] },
		{ path: 'B.md', threads: [thread('new', [message('new', 'dev', 2, mention()), message('new', 'ana', 30)])] },
		{ path: 'C.md', threads: [thread('mid', [message('mid', 'dev', 20, mention())])] }
	]
	const items = inboxItems(files, 'me')
	expect(items.map((item) => item.thread.id)).toEqual(['new', 'mid', 'old'])
	expect(items[0].newest.by).toBe('ana')
	expect(items[0].path).toBe('B.md')
})

test('unread counts threads with a message by someone else newer than the last seen here; my own never count', () => {
	const read = thread('read', [message('read', 'dev', 1, mention())])
	const unseen = thread('unseen', [message('unseen', 'dev', 2, mention())])
	const newer = thread('newer', [message('newer', 'me', 3), message('newer', 'dev', 4), message('newer', 'dev', 6)])
	const ownLast = thread('ownLast', [message('ownLast', 'me', 7), message('ownLast', 'dev', 8), message('ownLast', 'me', 9)])
	const items = inboxItems([{ path: 'A.md', threads: [read, unseen, newer, ownLast] }], 'me')
	const seen: Record<string, string> = { read: read.messages[0].at, newer: newer.messages[1].at, ownLast: ownLast.messages[1].at }
	expect(unreadCount(items, (id) => seen[id], 'me')).toBe(2)
})

test('search matches messages, authors and the file path, every word', () => {
	const files = [
		{ path: 'Work/Budget.md', threads: [thread('t1', [message('t1', 'dev', 1, `${mention()} check the chart`)])] },
		{ path: 'Home/List.md', threads: [thread('t2', [message('t2', 'ana', 2, `${mention()} milk`)])] }
	]
	const items = inboxItems(files, 'me')
	const nameOf = (by: string, name: string) => (by === 'dev' ? 'Dev Gupta' : name)
	const found = (search: string) => searchInbox(items, search, nameOf).map((item) => item.thread.id)
	expect(found('')).toEqual(['t2', 't1'])
	expect(found('budget')).toEqual(['t1'])
	expect(found('gupta chart')).toEqual(['t1'])
	expect(found('@arthur milk')).toEqual(['t2'])
	expect(found('oxidian-person')).toEqual([])
})

test('file titles drop folders and the extension', () => {
	expect(fileTitle('Work/Budget.md')).toBe('Budget')
	expect(fileTitle('.hidden')).toBe('.hidden')
	expect(fileTitle('Plain')).toBe('Plain')
})

test('announced: fresh mentions of me by others, after loading, not yet seen here', () => {
	const since = '2026-12-12T10:05:00Z'
	const before = message('t1', 'dev', 4, mention())
	const after = message('t1', 'dev', 6, mention())
	const own = message('t1', 'me', 7, mention())
	const other = message('t1', 'dev', 8, mention('ana'))
	const seenAlready = message('t2', 'dev', 9, mention())
	const seen: Record<string, string> = { t2: seenAlready.at }
	const announced = mentionsToAnnounce([before, after, own, other, seenAlready], { me: 'me', since, seenAt: (id) => seen[id] })
	expect(announced).toEqual([after])
})
