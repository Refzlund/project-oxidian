import { afterAll, beforeAll, expect, test } from 'bun:test'
import { applyEdits, findSections, type Edit } from '@oxidian/comments/section'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import type { CommentHost, CommentWrite, Draft } from './host'
import type { CommentsStore as Store, FileThreads as File } from './store.svelte'

/*
	The store against a fake host that keeps a note's text and applies each write the way the real hosts do:
	the section edits worked out against its text at that moment, and a `<oc-…>` tag for an added anchor.
*/

let runes: CompiledRunes
let CommentsStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['store'])
	CommentsStore = (await runes.load<{ CommentsStore: typeof Store }>('store')).CommentsStore
})
afterAll(() => runes.remove())

/** A note host in memory, recording every write and the edits it made. */
function fakeHost(initial: string, path = 'Note.md') {
	let text = initial
	let refusal: string | null = null
	/** Runs before a write is applied: another device's change landing while the write waited. */
	const waiting = { before: (current: string) => current }
	const listeners = new Set<(what: 'text' | 'layout') => void>()
	const writes: { change: CommentWrite; edits: readonly Edit[] }[] = []
	const host: CommentHost = {
		kind: 'note',
		path,
		layers: { content: null as unknown as HTMLElement, pane: null as unknown as HTMLElement },
		presentation: 'gutter',
		contentToPane: (p) => p,
		visible: () => ({ x: 0, y: 0, w: 800, h: 600 }),
		text: () => text,
		anchors: () => [],
		subscribe(changed) {
			listeners.add(changed)
			return () => listeners.delete(changed)
		},
		reveal: async () => true,
		cannotWrite: () => refusal,
		async write(change) {
			text = waiting.before(text)
			const edits = change.section(text)
			writes.push({ change, edits })
			text = applyEdits(text, edits)
			const anchor = change.anchor
			if (anchor?.kind === 'add') text = `<oc-${anchor.thread}>here</oc-${anchor.thread}> ` + text
			if (anchor?.kind === 'remove') text = text.replace(new RegExp(`</?oc-${anchor.thread}>`, 'g'), '')
		}
	}
	return {
		host,
		writes,
		edit(next: string) {
			text = next
			for (const listener of listeners) listener('text')
		},
		refuse(reason: string | null) {
			refusal = reason
		},
		listeners,
		waiting
	}
}

const draft: Draft = { at: { x: 0, y: 0 }, spot: { from: 0, to: 4 } }

/** A store whose clock and ids are fixed, with the user as `me` unless changed. */
function setup(initial = 'Some note text.\n') {
	const fake = fakeHost(initial)
	let ids = 0
	const state = { me: { by: 'me', name: 'Me' }, gate: null as string | null }
	const store = new CommentsStore({
		author: () => state.me,
		gate: () => state.gate,
		now: () => new Date('2026-12-12T10:00:00Z'),
		makeId: () => `id${String(++ids).padStart(6, '0')}`
	})
	const detach = store.attach(fake.host)
	const file = store.fileFor('Note.md') as File
	return { fake, store, file, state, detach }
}

/** Every edit only inserts or removes one whole line (or adds a whole new section), never rewrites around it. */
function lineCount(edit: Edit, text: string) {
	return { removed: text.slice(edit.from, edit.to).split('\n').length - 1, inserted: edit.insert.split('\n').length - 1 }
}

test('starting a thread: one write, the section created with the thread and its message, the anchor added, undoable', async () => {
	const { fake, file } = setup()
	const outcome = await file.start(fake.host, draft, 'First!')
	expect(outcome).toEqual({ ok: true, thread: 'id000001' })
	expect(fake.writes).toHaveLength(1)
	const [{ change, edits }] = fake.writes
	expect(change.undoable).toBe(true)
	expect(change.anchor).toEqual({ kind: 'add', thread: 'id000001', draft })
	expect(edits).toHaveLength(1)
	expect(edits[0].from).toBe(edits[0].to)
	expect(file.threads.map((t) => [t.id, t.messages.map((m) => m.text)])).toEqual([['id000001', ['First!']]])
	expect(file.detached).toEqual([])
})

/** A note with one thread already started by `by`, its card's message id `id000002`. */
async function withThread(by = 'me') {
	const s = setup()
	s.state.me = { by, name: by }
	await s.file.start(s.fake.host, draft, 'Start')
	s.state.me = { by: 'me', name: 'Me' }
	s.fake.writes.length = 0
	return s
}

for (const [name, act] of [
	['a reply', (f: File, h: CommentHost) => f.reply(h, 'id000001', 'Reply')],
	['a resolve', (f: File, h: CommentHost) => f.resolve(h, 'id000001')],
	['a reopen', (f: File, h: CommentHost) => f.reopen(h, 'id000001')]
] as const) {
	test(`${name}: one single-line insert before the closing -->, outside undo, no anchor change`, async () => {
		const { fake, file } = await withThread()
		const before = fake.host.text()
		await act(file, fake.host)
		expect(fake.writes).toHaveLength(1)
		const [{ change, edits }] = fake.writes
		expect(change.undoable).toBe(false)
		expect(change.anchor).toBeUndefined()
		expect(edits).toHaveLength(1)
		expect(lineCount(edits[0], before)).toEqual({ removed: 0, inserted: 1 })
		expect(edits[0].from).toBe(findSections(before)[0].closeFrom)
	})
}

test('resolve and reopen change the thread state', async () => {
	const { fake, file } = await withThread()
	await file.resolve(fake.host, 'id000001')
	expect(file.byId.get('id000001')?.resolved).toBe(true)
	await file.reopen(fake.host, 'id000001')
	expect(file.byId.get('id000001')?.resolved).toBe(false)
})

test('editing your own message: one edit replacing that whole line, its ending included, outside undo', async () => {
	const { fake, file } = await withThread()
	const before = fake.host.text()
	expect((await file.editOwn(fake.host, 'id000002', 'Started <here>')).ok).toBe(true)
	const [{ change, edits }] = fake.writes
	expect(change.undoable).toBe(false)
	expect(edits).toHaveLength(1)
	// (The whole line, ending included, as `replaceLine` writes it: a line in, a line out.)
	expect(lineCount(edits[0], before)).toEqual({ removed: 1, inserted: 1 })
	const replaced = before.slice(edits[0].from, edits[0].to)
	expect(replaced).toContain('"id":"id000002"')
	expect(replaced.split('\n').filter(Boolean)).toHaveLength(1)
	expect(edits[0].from === 0 || before[edits[0].from - 1] === '\n').toBe(true)
	const message = file.byId.get('id000001')!.messages[0]
	expect([message.text, message.edited]).toEqual(['Started <here>', '2026-12-12T10:00:00.000Z'])
})

test('deleting your own message: one edit removing exactly its line, outside undo', async () => {
	const { fake, file } = await withThread()
	await file.reply(fake.host, 'id000001', 'Oops')
	fake.writes.length = 0
	const before = fake.host.text()
	await file.deleteOwn(fake.host, 'id000003')
	const [{ change, edits }] = fake.writes
	expect(change.undoable).toBe(false)
	expect(edits).toHaveLength(1)
	expect(lineCount(edits[0], before)).toEqual({ removed: 1, inserted: 0 })
	expect(file.byId.get('id000001')!.messages.map((m) => m.text)).toEqual(['Start'])
})

test("someone else's message: edit and delete are refused, nothing written", async () => {
	const { fake, file } = await withThread('dev')
	expect(file.isOwn('id000002')).toBe(false)
	expect(await file.editOwn(fake.host, 'id000002', 'x')).toEqual({ ok: false, reason: 'Only your own messages can be edited.' })
	expect(await file.deleteOwn(fake.host, 'id000002')).toEqual({ ok: false, reason: 'Only your own messages can be deleted.' })
	expect(fake.writes).toHaveLength(0)
})

test('an edit of a message deleted elsewhere is refused; one deleted while the write waited writes no edit', async () => {
	const { fake, file } = await withThread()
	const withoutMessage = (text: string) => text.replace(/^.*"id":"id000002".*\n/m, '')
	fake.waiting.before = withoutMessage
	expect((await file.editOwn(fake.host, 'id000002', 'x')).ok).toBe(true)
	expect(fake.writes[0].edits).toEqual([])

	fake.waiting.before = (text) => text
	expect((await file.editOwn(fake.host, 'id000002', 'x')).ok).toBe(false)
})

test('deleting a thread: only its starter; every line removed and the anchor too, as one undo step', async () => {
	const other = await withThread('dev')
	expect(other.file.isStarter('id000001')).toBe(false)
	expect((await other.file.deleteThread(other.fake.host, 'id000001')).ok).toBe(false)
	expect(other.fake.writes).toHaveLength(0)

	const { fake, file } = await withThread()
	await file.reply(fake.host, 'id000001', 'More')
	await file.resolve(fake.host, 'id000001')
	fake.writes.length = 0
	expect((await file.deleteThread(fake.host, 'id000001')).ok).toBe(true)
	const [{ change, edits }] = fake.writes
	expect(change.undoable).toBe(true)
	expect(change.anchor).toEqual({ kind: 'remove', thread: 'id000001' })
	expect(edits).toHaveLength(4)
	expect(file.threads).toEqual([])
	expect(fake.host.text()).not.toContain('oc-id000001')
})

test('placing a detached thread again: only the anchor, undoable, its lines untouched', async () => {
	const { fake, file } = await withThread()
	fake.edit(fake.host.text().replace(/<\/?oc-id000001>/g, ''))
	expect(file.detached.map((t) => t.id)).toEqual(['id000001'])
	await file.placeAgain(fake.host, 'id000001', draft)
	const [{ change, edits }] = fake.writes
	expect([change.undoable, change.anchor, edits]).toEqual([true, { kind: 'add', thread: 'id000001', draft }, []])
	expect(file.detached).toEqual([])
})

test("the host's or the build gate's reason refuses before anything is written", async () => {
	const { fake, file, state } = await withThread()
	fake.refuse('This note is read-only.')
	expect(await file.reply(fake.host, 'id000001', 'x')).toEqual({ ok: false, reason: 'This note is read-only.' })
	fake.refuse(null)
	state.gate = 'Waiting for 2 devices to update'
	expect(await file.start(fake.host, draft, 'x')).toEqual({ ok: false, reason: 'Waiting for 2 devices to update' })
	expect(fake.writes).toHaveLength(0)
})

test('detached threads are worked out from the text: a reply without its anchor, a tag in a drawing block', async () => {
	const { fake, file } = await withThread()
	await file.start(fake.host, draft, 'Second')
	const text = fake.host.text().replace(/<\/?oc-id000003>/g, '')
	fake.edit(text)
	expect(file.detached.map((t) => t.id)).toEqual(['id000003'])
	fake.edit(text + '\n```oxidian-drawing\n{"id":"c1","type":"comment","thread":"id000003"}\n```\n')
	expect(file.detached).toEqual([])
})

test("hosts of one file share its threads; the file is dropped when the last one detaches", async () => {
	const { store, fake, detach } = setup()
	const second = fakeHost('Other copy', 'Note.md')
	const detachSecond = store.attach(second.host)
	expect(store.fileFor('Note.md')!.text).toBe('Other copy')
	fake.edit('Newest')
	expect(store.fileFor('Note.md')!.text).toBe('Newest')
	detach()
	expect(store.fileFor('Note.md')).not.toBeNull()
	expect(fake.listeners.size).toBe(0)
	detachSecond()
	expect(store.fileFor('Note.md')).toBeNull()
})

test('a host whose view has not loaded its file yet (text null) attaches without throwing, then reads the file when it arrives', () => {
	const fake = fakeHost('')
	let loaded: string | null = null
	const host: CommentHost = { ...fake.host, text: () => loaded as unknown as string }
	const store = new CommentsStore({ author: () => ({ by: 'me', name: 'Me' }), gate: () => null, now: () => new Date(0), makeId: () => 'id000001' })
	expect(() => store.attach(host)).not.toThrow()
	const file = store.fileFor('Note.md') as File
	expect(file.threads).toEqual([])
	loaded = 'Text\n\n<!-- oxidian-comments\n{"id":"t0000001","type":"thread","by":"a","name":"A","at":"1"}\n-->\n'
	for (const listener of fake.listeners) listener('text')
	expect(file.threads.map((t) => t.id)).toEqual(['t0000001'])
})
