import { expect, test } from 'bun:test'
import type { CommentLine } from '@oxidian/comments/lines'
import { formatMention } from '@oxidian/comments/mentions'
import { appendLines, applyEdits } from '@oxidian/comments/section'
import { CommentIndex, type IndexChange } from './inbox-index'
import { announceMentions } from './inbox-notice'

/*
	The index against a vault in memory (the events `index.ts` feeds it from Obsidian's vault), and the mention
	notice on top of it.
*/

/** A vault in memory, counting reads per path. */
function fakeVault(initial: Record<string, string>) {
	const texts = new Map(Object.entries(initial))
	const reads = new Map<string, number>()
	return {
		texts,
		reads,
		files: () => [...texts.keys()].filter((path) => path.endsWith('.md')),
		read: async (path: string) => {
			reads.set(path, (reads.get(path) ?? 0) + 1)
			const text = texts.get(path)
			if (text === undefined) throw new Error(`no file ${path}`)
			return text
		}
	}
}

let counter = 0
const at = (minute: number) => `2026-12-12T10:${String(minute).padStart(2, '0')}:00Z`
/** A thread's lines: its thread line and one message. */
const started = (thread: string, by: string, minute: number, text: string): CommentLine[] => [
	{ id: thread, type: 'thread', by, name: by.toUpperCase(), at: at(minute) },
	{ id: `m${++counter}`, type: 'message', thread, by, name: by.toUpperCase(), at: at(minute), text }
]
const reply = (thread: string, by: string, minute: number, text: string): CommentLine[] => [
	{ id: `m${++counter}`, type: 'message', thread, by, name: by === 'dev' ? 'Dev Gupta' : by.toUpperCase(), at: at(minute), text }
]
/** A note's text with `lines` added to its comments section. */
const withLines = (text: string, lines: CommentLine[]) => applyEdits(text, [appendLines(text, lines)])
const mentionMe = `hey ${formatMention('Arthur', 'me')}`

/** An index over `files`, loaded, with every change it reports. */
async function loaded(files: Record<string, string>) {
	const vault = fakeVault(files)
	const index = new CommentIndex(vault, 0)
	const changes: IndexChange[] = []
	index.subscribe((change) => changes.push(change))
	await index.load()
	return { vault, index, changes }
}

test('loading reads every Markdown file, holds only files with threads, and reports nothing fresh', async () => {
	const { index, changes } = await loaded({
		'A.md': withLines('Note A', started('t1', 'dev', 1, mentionMe)),
		'B.md': 'Just text',
		'C.md': 'Mentions oxidian-comments in prose only'
	})
	expect(index.loaded).toBe(true)
	expect(index.files().map((file) => file.path)).toEqual(['A.md'])
	expect(index.threadsOf('A.md').map((thread) => thread.id)).toEqual(['t1'])
	expect(changes).toEqual([{ paths: ['A.md'], fresh: [] }])
})

test('a modified file is read again, and only its new messages are fresh', async () => {
	const first = withLines('Note', started('t1', 'dev', 1, 'start'))
	const { vault, index, changes } = await loaded({ 'A.md': first })
	changes.length = 0

	const added = reply('t1', 'dev', 2, mentionMe)
	vault.texts.set('A.md', withLines(first, added))
	index.changed('A.md')
	await index.flush()

	expect(changes).toHaveLength(1)
	expect(changes[0].paths).toEqual(['A.md'])
	expect(changes[0].fresh.map((entry) => entry.message.id)).toEqual([added[0].id])
	expect(index.threadsOf('A.md')[0].messages).toHaveLength(2)
})

test('changes to one path settle into one read', async () => {
	const { vault, index } = await loaded({ 'A.md': 'text' })
	vault.reads.clear()
	index.changed('A.md')
	index.changed('A.md')
	index.changed('A.md')
	await index.flush()
	expect(vault.reads.get('A.md')).toBe(1)
})

test('a renamed file keeps its threads under the new path and reports nothing fresh', async () => {
	const { vault, index, changes } = await loaded({ 'Old.md': withLines('x', started('t1', 'dev', 1, mentionMe)) })
	changes.length = 0
	vault.texts.set('New.md', vault.texts.get('Old.md')!)
	vault.texts.delete('Old.md')
	index.renamed('Old.md', 'New.md')
	await index.flush()

	expect(index.files().map((file) => file.path)).toEqual(['New.md'])
	expect(changes.flatMap((change) => change.fresh)).toEqual([])
})

test('a deleted file leaves the index', async () => {
	const { vault, index, changes } = await loaded({ 'A.md': withLines('x', started('t1', 'dev', 1, 'hi')), 'B.md': withLines('y', started('t2', 'dev', 1, 'hi')) })
	changes.length = 0
	vault.texts.delete('A.md')
	index.deleted('A.md')
	expect(index.files().map((file) => file.path)).toEqual(['B.md'])
	expect(changes).toEqual([{ paths: ['A.md'], fresh: [] }])
})

test('a delete drops a change still waiting for the same path', async () => {
	const { vault, index } = await loaded({ 'A.md': withLines('x', started('t1', 'dev', 1, 'hi')) })
	index.changed('A.md')
	vault.texts.delete('A.md')
	index.deleted('A.md')
	await index.flush()
	expect(index.files()).toEqual([])
})

test('a read overtaken by a newer read of the same path is dropped', async () => {
	let release: (text: string) => void = () => {}
	const older = withLines('x', started('t1', 'dev', 1, 'old'))
	let calls = 0
	const index = new CommentIndex(
		{
			files: () => [],
			read: (path) => {
				calls++
				// The first read hangs until released; the second answers at once with the newer text.
				if (calls === 1) return new Promise((resolve) => (release = resolve))
				return Promise.resolve(withLines('x', [...started('t1', 'dev', 1, 'old'), ...reply('t1', 'ana', 2, 'new')]))
			}
		},
		0
	)
	await index.load()
	index.changed('A.md')
	await new Promise((resolve) => setTimeout(resolve, 5))
	index.changed('A.md')
	await new Promise((resolve) => setTimeout(resolve, 5))
	release(older)
	await index.flush()
	expect(index.threadsOf('A.md')[0].messages.map((m) => m.text)).toEqual(['old', 'new'])
})

test('a file that cannot be read keeps its last threads', async () => {
	const { vault, index } = await loaded({ 'A.md': withLines('x', started('t1', 'dev', 1, 'hi')) })
	vault.texts.delete('A.md')
	const warn = console.warn
	console.warn = () => {}
	try {
		index.changed('A.md')
		await index.flush()
	} finally {
		console.warn = warn
	}
	expect(index.threadsOf('A.md').map((thread) => thread.id)).toEqual(['t1'])
})

/** An index with the notice on top from before its first load, recording every notice shown. */
async function withNotices(files: Record<string, string>, seen: Record<string, string> = {}) {
	const vault = fakeVault(files)
	const index = new CommentIndex(vault, 0)
	const shown: { text: string; click: () => void }[] = []
	const opened: [string, string][] = []
	announceMentions(index, {
		enabled: () => true,
		me: () => 'me',
		since: at(0),
		seenAt: (thread) => seen[thread],
		nameOf: (_by, name) => name,
		show: (text, click) => shown.push({ text, click }),
		open: (path, thread) => opened.push([path, thread])
	})
	await index.load()
	return { vault, index, shown, opened }
}

test('first load is silent, even for mentions newer than the plugin', async () => {
	const { shown } = await withNotices({ 'A.md': withLines('x', started('t1', 'dev', 5, mentionMe)) })
	expect(shown).toEqual([])
})

test('a new mention by someone else is announced once, and clicking opens its thread', async () => {
	const first = withLines('x', started('t1', 'me', 1, 'start'))
	const { vault, index, shown, opened } = await withNotices({ 'Work/Budget.md': first })
	vault.texts.set('Work/Budget.md', withLines(first, reply('t1', 'dev', 2, mentionMe)))
	index.changed('Work/Budget.md')
	await index.flush()
	// The same text read again (another save) announces nothing more.
	index.changed('Work/Budget.md')
	await index.flush()

	expect(shown.map((notice) => notice.text)).toEqual(['Dev Gupta mentioned you in Budget'])
	shown[0].click()
	expect(opened).toEqual([['Work/Budget.md', 't1']])
})

test('my own message mentioning me, and a mention already seen here, are silent', async () => {
	const first = withLines('x', started('t1', 'dev', 1, 'start'))
	const { vault, index, shown } = await withNotices({ 'A.md': first }, { t1: at(3) })
	vault.texts.set('A.md', withLines(first, [...reply('t1', 'me', 2, mentionMe), ...reply('t1', 'dev', 3, mentionMe)]))
	index.changed('A.md')
	await index.flush()
	expect(shown).toEqual([])
})

test('the paths that may hold comments: files with threads and files whose change is still waiting; unknown before loading', async () => {
	const vault = fakeVault({ 'A.md': withLines('Note A', started('t9', 'dev', 1, 'hi')), 'B.md': 'Just text', 'C.md': 'More text' })
	const index = new CommentIndex(vault, 10_000)
	expect(index.candidates()).toBeNull()
	await index.load()
	expect(index.candidates()).toEqual(['A.md'])

	// B just gained a comment: until the index reads it again, it is listed anyway.
	vault.texts.set('B.md', withLines('Just text', started('t8', 'dev', 2, 'new')))
	index.changed('B.md')
	expect(index.candidates()?.sort()).toEqual(['A.md', 'B.md'])
	await index.flush()
	expect(index.candidates()?.sort()).toEqual(['A.md', 'B.md'])
	index.dispose()
})

test('with Comments off nothing is read, and events are ignored; turned on, it reads; off again, it drops what it held', async () => {
	const vault = fakeVault({ 'A.md': withLines('Note A', started('t20', 'dev', 1, 'hi')), 'B.md': 'Just text' })
	const index = new CommentIndex(vault, 0)
	const changes: IndexChange[] = []
	index.subscribe((change) => changes.push(change))
	index.changed('A.md')
	index.renamed('A.md', 'A2.md')
	await index.flush()
	expect([...vault.reads]).toEqual([])
	expect(index.candidates()).toBeNull()

	index.start()
	await index.flush()
	await Bun.sleep(0)
	expect(index.loaded).toBe(true)
	expect(index.files().map((file) => file.path)).toEqual(['A.md'])

	index.stop()
	expect([index.loaded, index.files(), index.candidates()]).toEqual([false, [], null])
	expect(changes.at(-1)).toEqual({ paths: ['A.md'], fresh: [] })
	const reads = vault.reads.get('A.md')
	index.changed('A.md')
	await index.flush()
	expect(vault.reads.get('A.md')).toBe(reads)
	index.dispose()
})

test("the first read skips notes whose metadata can't hold a comments section, and pauses between batches", async () => {
	const files: Record<string, string> = { 'A.md': withLines('Note A', started('t21', 'dev', 1, 'hi')) }
	for (let i = 0; i < 20; i++) files[`P${i}.md`] = `Plain ${i}`
	const vault = fakeVault(files)
	let pauses = 0
	const plain = (path: string) => path.startsWith('P') && Number(path.slice(1, -3)) < 10
	const index = new CommentIndex({ ...vault, mayHold: (path) => !plain(path), pause: async () => void pauses++ }, 0)
	await index.load()
	expect(index.files().map((file) => file.path)).toEqual(['A.md'])
	expect([...vault.reads.keys()].filter(plain)).toEqual([])
	// 11 notes read, 8 at a time: one pause.
	expect([vault.reads.size, pauses]).toEqual([11, 1])
})

test("a note's metadata: only plain sections can't hold a comments section; none known yet may", async () => {
	const { sectionsMayHoldComments } = await import('./inbox-index')
	expect(sectionsMayHoldComments([{ type: 'heading' }, { type: 'paragraph' }, { type: 'list' }])).toBe(false)
	expect(sectionsMayHoldComments([{ type: 'paragraph' }, { type: 'html' }])).toBe(true)
	expect(sectionsMayHoldComments([{ type: 'comment' }])).toBe(true)
	expect(sectionsMayHoldComments(undefined)).toBe(true)
})

test('a note ending in a math block may hold one: a `$$` never closed takes in a comments section after it (mutant: math always plain)', async () => {
	const { sectionsMayHoldComments } = await import('./inbox-index')
	expect(sectionsMayHoldComments([{ type: 'paragraph' }, { type: 'math' }])).toBe(true)
	// A math block with text after it was closed.
	expect(sectionsMayHoldComments([{ type: 'math' }, { type: 'paragraph' }])).toBe(false)
})

test('the index follows the Comments setting: off at the start reads nothing; turned on it reads; off it stops', async () => {
	const { runWhile } = await import('./inbox-index')
	const vault = fakeVault({ 'A.md': withLines('Note A', started('t22', 'dev', 1, 'hi')) })
	const index = new CommentIndex(vault, 0)
	let enabled = false
	const listeners = new Set<() => void>()
	const stop = runWhile(index, () => enabled, (listener) => (listeners.add(listener), () => listeners.delete(listener)))
	await Bun.sleep(0)
	expect(vault.reads.size).toBe(0)
	enabled = true
	for (const listener of listeners) listener()
	await Bun.sleep(0)
	expect(index.loaded).toBe(true)
	enabled = false
	for (const listener of listeners) listener()
	expect(index.loaded).toBe(false)
	stop()
	expect(listeners.size).toBe(0)
})
