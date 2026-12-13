import { expect, test } from 'bun:test'
import type { Thread } from '@oxidian/comments/fold'
import type { MessageLine } from '@oxidian/comments/lines'
import { formatMention } from '@oxidian/comments/mentions'
import { defaultFilter, filterThreads, inReadingOrder, type PanelFilter } from './panel-filter'

const message = (thread: string, by: string, text: string, n = 0): MessageLine => ({ id: `${thread}m${n}`, type: 'message', thread, by, name: by.toUpperCase(), at: `2026-12-12T10:0${n}:00Z`, text })
const thread = (id: string, by: string, texts: [string, string][], resolved = false): Thread => ({
	id,
	by,
	name: by.toUpperCase(),
	at: '2026-12-12T10:00:00Z',
	resolved,
	messages: texts.map(([author, text], n) => message(id, author, text, n))
})

const threads = [
	thread('t1', 'me', [['me', 'Budget looks off']]),
	thread('t2', 'dev', [['dev', 'Please check the chart'], ['me', 'On it']]),
	thread('t3', 'dev', [['dev', `Over to you ${formatMention('Arthur R', 'me')}`]]),
	thread('t4', 'dev', [['dev', 'Fixed the typo']], true),
	thread('t5', 'ana', [['ana', 'Where did this go?']])
]
const ctx = { me: 'me', detached: new Set(['t5', 't4']), nameOf: (by: string, name: string) => (by === 'dev' ? 'Dev Gupta' : name) }
const ids = (filter: Partial<PanelFilter>) => filterThreads(threads, { ...defaultFilter, ...filter }, ctx).map((t) => t.id)

test('open, resolved and all', () => {
	expect(ids({})).toEqual(['t1', 't2', 't3', 't5'])
	expect(ids({ state: 'resolved' })).toEqual(['t4'])
	expect(ids({ state: 'all' })).toEqual(['t1', 't2', 't3', 't4', 't5'])
})

test('mine: threads started or written in by the user', () => {
	expect(ids({ mine: true })).toEqual(['t1', 't2'])
})

test('mentions me: a message mentions the user', () => {
	expect(ids({ mentionsMe: true })).toEqual(['t3'])
})

test('detached, combined with the state filter', () => {
	expect(ids({ detached: true })).toEqual(['t5'])
	expect(ids({ detached: true, state: 'all' })).toEqual(['t4', 't5'])
})

test('search: every word, any case, in messages or authors as shown; mentions read as their name', () => {
	expect(ids({ search: 'CHART please' })).toEqual(['t2'])
	expect(ids({ search: 'gupta' })).toEqual(['t2', 't3'])
	expect(ids({ search: '@arthur' })).toEqual(['t3'])
	expect(ids({ search: 'oxidian-person' })).toEqual([])
	expect(ids({ search: '   ' })).toEqual(['t1', 't2', 't3', 't5'])
})

test('reading order: anchored threads in the order given, the rest after in started order', () => {
	expect(inReadingOrder(threads, ['t3', 't1', 'gone']).map((t) => t.id)).toEqual(['t3', 't1', 't2', 't4', 't5'])
})
