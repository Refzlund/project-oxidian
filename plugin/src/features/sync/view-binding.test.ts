import { describe, expect, spyOn, test } from 'bun:test'
import { toBase64 } from '@oxidian/protocol'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import type { LiveHost, LiveLink } from '../../shared/live-view'
import { ViewBindings } from './view-binding'

/*
	`ViewBindings` against a stand-in workspace (its leaves' views) and engine (`openNote`), with views that
	record what they're given. The live documents are plain Yjs documents: what matters here is which view is
	bound to which note, and when.
*/

/**
 * A note opened live: its document, and how it was let go: `closed` (the document written over the file: the view
 * left the note) or `released` (the file merged as a save: the view stays on it).
 */
function liveNote(text: string) {
	const doc = new Y.Doc()
	const ytext = doc.getText('content')
	ytext.insert(0, text)
	const note = {
		fileId: text,
		doc,
		text: ytext,
		segments: () => [ytext],
		keys: () => [text],
		onLayout() {},
		awareness: new Awareness(new Y.Doc()),
		level: 'edit' as 'edit' | 'read',
		answered: undefined as boolean | undefined,
		closedFns: [] as ((reason: string) => void)[],
		levelFns: [] as (() => void)[],
		onLevel(fn: () => void) {
			this.levelFns.push(fn)
		},
		onClosed(fn: (reason: string) => void) {
			this.closedFns.push(fn)
		},
		closed: false,
		/** What the close is told Obsidian last saved from the view, asked when the note is written. */
		saved: undefined as (() => string | undefined) | undefined,
		close(saved?: () => string | undefined) {
			this.closed = true
			this.saved = saved
		},
		released: false,
		/** What the release merged the file against (undefined: the text agreed before opening). */
		base: undefined as string | undefined,
		release(base?: string) {
			this.released = true
			this.base = base
		}
	}
	return note
}

/** A view that shows one note's text as is; `show` loads another note into it (as a pane switching notes). */
class TextHost implements LiveHost {
	/** What Obsidian last saved from (or loaded into) the view, as a `TextFileView` keeps it. */
	lastSavedData: string | null = null
	link: LiveLink | null = null
	attached: (LiveLink | null)[] = []
	/** What the view still waits for, letting its note go (a spreadsheet holding its sends for another's change). */
	settling: Promise<void> | null = null
	/** What the view does as it is let go (a spreadsheet sending what it held back). */
	liveLeaving?: () => void
	/** What the view does when told its note was renamed. */
	liveRenamed?: (path: string) => void
	constructor(
		public path: string | null,
		public text: string
	) {}
	liveFile() {
		return this.path
	}
	liveText() {
		return this.text
	}
	liveIncoming(text: string) {
		this.text = text
		return false
	}
	liveSent(_text: string) {}
	liveAttach(link: LiveLink | null) {
		this.link = link
		this.attached.push(link)
	}
	liveSettling() {
		return this.settling
	}
	/** A local edit. */
	type(text: string) {
		this.text = text
		this.link?.changed()
	}
}

/** Bindings over `hosts`, with an engine whose notes are made on first open. */
function setup(hosts: TextHost[], texts: Record<string, string>, wait: Record<string, number> = {}) {
	const notes = new Map<string, ReturnType<typeof liveNote>>()
	const opened: string[] = []
	const engine = {
		openNote: async (path: string) => {
			opened.push(path)
			// As the server's "opened" takes a moment to come back.
			if (wait[path]) await Bun.sleep(wait[path])
			if (!(path in texts)) return null
			const note = liveNote(texts[path])
			notes.set(path, note)
			return note
		},
		// (The server has all there is.)
		api: {
			noteState: async (key: string) => {
				const { doc } = [...notes.values()].find((note) => note.keys()[0] === key)!
				return { update: toBase64(Y.encodeStateAsUpdate(doc)), sv: toBase64(Y.encodeStateVector(doc)) }
			}
		}
	}
	const app = { workspace: { iterateAllLeaves: (fn: (leaf: { view: unknown }) => void) => hosts.forEach((view) => fn({ view })) } }
	const bindings = new ViewBindings(app as never, () => engine as never)
	return { bindings, notes, opened }
}

test('a spreadsheet or drawing view that loaded a note is bound to it, and its edits reach the live document', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = await (async () => {
		const s = setup([host], { 'Budget.md': 'a\n' })
		await s.bindings.refresh()
		return s
	})()
	expect(host.link).not.toBeNull()
	host.type('a\nb\n')
	await Bun.sleep(0)
	expect(notes.get('Budget.md')!.text.toString()).toBe('a\nb\n')
	bindings.unbindAll()
	expect(host.link).toBeNull()
	// Sync stopped, the view still on its note: released, so a save the view makes later is never overwritten by a
	// queued write of the document.
	expect(notes.get('Budget.md')!.released).toBe(true)
	expect(notes.get('Budget.md')!.closed).toBe(false)
	expect(notes.get('Budget.md')!.text.toString()).toBe('a\nb\n')
})

test('what a view says is only for those there now goes beside the text under a name of its own', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const waiting = [{ asks: 1 }, { change: 1 }]
	Object.assign(host, { liveOps: () => waiting.splice(0), liveMomentary: (op: object) => 'asks' in op })
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	waiting.push({ asks: 1 }, { change: 1 })
	host.type('a\nb\n')
	await Bun.sleep(0)
	const entries = notes.get('Budget.md')!.text.doc!.getArray<{ author: string; seq: number; op: object }>('live-ops').toArray()
	const [asked, changed] = ['asks', 'change'].map((key) => entries.find(({ op }) => key in op)!)
	expect([asked.seq, changed.seq]).toEqual([1, 1])
	expect(asked.author).not.toBe(changed.author)
	bindings.unbindAll()
})

test('a view says which line is which record: of one with two lines, two people who each leave another one keep it', async () => {
	const doubled = 'x=1\nx=2\n'
	const hosts = [new TextHost('Budget.md', doubled), new TextHost('Budget.md', doubled)]
	for (const host of hosts) Object.assign(host, { liveRecordOf: (line: string) => /^\w+/.exec(line)?.[0] ?? null })
	const people = hosts.map((host) => setup([host], { 'Budget.md': doubled }))
	for (const { bindings } of people) await bindings.refresh()
	const docs = people.map(({ notes }) => notes.get('Budget.md')!.doc)
	// (Each stand-in engine made a document of its own: the second one gets the first's.)
	docs[1].getText('content').delete(0, doubled.length)
	Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]))
	await Bun.sleep(0)
	expect(hosts[1].text).toBe(doubled)

	hosts[0].type('x=1\n')
	hosts[1].type('x=2\n')
	await Bun.sleep(0)
	const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc))
	for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update)
	const [one, other] = docs.map((doc) => doc.getText('content').toString())
	expect(one.split('\n').sort()).toEqual(['', 'x=1', 'x=2'])
	expect(other).toBe(one)
	for (const { bindings } of people) bindings.unbindAll()
})

test('sync stopping after a view moved to another note (no refresh yet) closes the note it left', async () => {
	const host = new TextHost('One.md', 'one\n')
	const { bindings, notes } = setup([host], { 'One.md': 'one\n' })
	await bindings.refresh()
	host.path = 'Two.md'
	host.text = 'two\n'
	bindings.unbindAll()
	expect(notes.get('One.md')!.closed).toBe(true)
	expect(notes.get('One.md')!.released).toBe(false)
	expect(notes.get('One.md')!.text.toString()).toBe('one\n')
})

test('sync stopping after a view closed (no refresh yet) closes its note', async () => {
	const host = new TextHost('One.md', 'one\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'One.md': 'one\n' })
	await bindings.refresh()
	hosts.length = 0
	bindings.unbindAll()
	expect(notes.get('One.md')!.closed).toBe(true)
	expect(notes.get('One.md')!.released).toBe(false)
})

test('a view not showing a note yet (still reading it) is left alone', async () => {
	const host = new TextHost(null, '')
	const { bindings, opened } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	expect(opened).toEqual([])
	expect(host.link).toBeNull()
})

test("a pane switching to another note lets the first go, and never writes the second note's text into the first", async () => {
	const host = new TextHost('One.md', 'one\n')
	const { bindings, notes } = setup([host], { 'One.md': 'one\n', 'Two.md': 'two\n' })
	await bindings.refresh()
	const one = notes.get('One.md')!
	// The pane now shows Two (its text loaded), before sync looked again; a change was still queued for One.
	host.link?.changed()
	host.path = 'Two.md'
	host.text = 'two\n'
	await Bun.sleep(0)
	expect(one.text.toString()).toBe('one\n')
	await bindings.refresh()
	expect(one.closed).toBe(true)
	expect(one.released).toBe(false)
	expect(one.text.toString()).toBe('one\n')
	expect(notes.get('Two.md')!.closed).toBe(false)
	expect(host.link?.awareness).toBe(notes.get('Two.md')!.awareness)
})

test('a view closed (no longer among the leaves) is let go, its last edit sent first', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.text = 'a\nlast\n'
	hosts.length = 0
	await bindings.refresh()
	expect(notes.get('Budget.md')!.text.toString()).toBe('a\nlast\n')
	expect(notes.get('Budget.md')!.closed).toBe(true)
	expect(notes.get('Budget.md')!.released).toBe(false)
})

test('the server closing the note (access lost, deleted) lets the view go back to the disk', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	for (const fn of notes.get('Budget.md')!.closedFns) fn('hidden')
	expect(host.link).toBeNull()
	// The view stays on the note: released, never a write of the document over the file.
	expect(notes.get('Budget.md')!.released).toBe(true)
	expect(notes.get('Budget.md')!.closed).toBe(false)
})

test('a pane that moved to another note while the first was being opened ends up bound to the second', async () => {
	const host = new TextHost('One.md', 'one\n')
	const { bindings, notes } = setup([host], { 'One.md': 'one\n', 'Two.md': 'two\n' })
	const first = bindings.refresh()
	// Before the server answered for One, the pane shows Two, and its load asks for a refresh.
	host.path = 'Two.md'
	host.text = 'two\n'
	void bindings.refresh()
	await first
	// An opening the view never fed: released, never a write of the document over the file (which the view may
	// have saved meanwhile, as One, before it moved on).
	expect(notes.get('One.md')!.released).toBe(true)
	expect(notes.get('One.md')!.closed).toBe(false)
	expect(host.link?.awareness).toBe(notes.get('Two.md')!.awareness)
})

test('a pane that moves to another note is let go of at once, though another pane’s note is still being opened (a download can take that long)', async () => {
	const slow = new TextHost('Slow.md', '')
	const host = new TextHost('One.md', 'one\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'One.md': 'one\n', 'Two.md': 'two\n', 'Slow.md': '' }, { 'Slow.md': 60 })
	await bindings.refresh()
	expect(host.link).not.toBeNull()
	hosts.unshift(slow)
	const opening = bindings.refresh()
	host.path = 'Two.md'
	host.text = 'two\n'
	void bindings.refresh()
	// (Before anything is waited for.)
	expect([host.link, notes.get('One.md')!.closed, notes.has('Slow.md')]).toEqual([null, true, false])
	await opening
	expect(host.link!.awareness).toBe(notes.get('Two.md')!.awareness)
	expect(slow.link).not.toBeNull()
})

test('a pane that moved to another note is let go of before another pane’s note, first in the list, is opened', async () => {
	const slow = new TextHost('Slow.md', '')
	const host = new TextHost('One.md', 'one\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'One.md': 'one\n', 'Two.md': 'two\n', 'Slow.md': '' }, { 'Slow.md': 60 })
	await bindings.refresh()
	hosts.unshift(slow)
	host.path = 'Two.md'
	host.text = 'two\n'
	const opening = bindings.refresh()
	await Bun.sleep(5)
	expect([host.link, notes.get('One.md')!.closed, notes.has('Slow.md')]).toEqual([null, true, false])
	await opening
	expect(host.link!.awareness).toBe(notes.get('Two.md')!.awareness)
})

test('the link marks where the document is and says whether a mark is reached; no mark while the view withholds its text', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	let withheld = false
	Object.assign(host, { liveWithholds: () => withheld })
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.type('a\nb\n')
	const mark = host.link!.mark!()!
	const { doc } = notes.get('Budget.md')!
	expect(mark).toEqual({ 'a\n': [doc.clientID, Y.getState(doc.store, doc.clientID)] })
	expect(host.link!.covers!(mark)).toBe(true)
	expect(host.link!.covers!({ 'a\n': [doc.clientID, mark['a\n'][1] + 1] })).toBe(false)
	withheld = true
	expect(host.link!.mark!()).toBeNull()
	bindings.unbindAll()
})

test('the link says what the note’s properties wait for: the file being read, the view’s own not in the note, the server', async () => {
	const host = new TextHost('Budget.md', '---\na: 1\n---\n')
	let unread = false
	Object.assign(host, { liveUnread: () => unread })
	const { bindings, notes } = setup([host], { 'Budget.md': '---\na: 1\n---\n' })
	await bindings.refresh()
	const waits = () => host.link!.propertiesWait!()
	expect(waits()).toBe('unsent')
	await Bun.sleep(0)
	expect(waits()).toBeNull()
	host.text = '---\na: 2\n---\n'
	expect(waits()).toBe('unsent')
	// (As the view has them, not as it hands them out: it may be holding them back.)
	host.text = '---\na: 1\n---\n'
	expect(waits()).toBeNull()
	Object.assign(host, { data: '---\na: 2\n---\n' })
	expect(waits()).toBe('unsent')
	unread = true
	expect(waits()).toBe('unread')
	// (Not connected: nobody has anything to keep.)
	notes.get('Budget.md')!.answered = false
	expect(waits()).toBe('unsent')
	notes.get('Budget.md')!.answered = true
	expect(waits()).toBe('unread')
	bindings.unbindAll()
})

test('two refreshes at once never let go of a view the other just bound', async () => {
	const one = new TextHost('One.md', 'one\n')
	const two = new TextHost(null, '')
	// Two's pane comes first: the first refresh passes it while it's still loading, then waits on One.
	const hosts = [two, one]
	const { bindings, notes } = setup(hosts, { 'One.md': 'one\n', 'Two.md': 'two\n' }, { 'One.md': 20 })
	// The second refresh, asked for when Two loaded, binds it while the first still waits.
	const first = bindings.refresh()
	two.path = 'Two.md'
	two.text = 'two\n'
	const second = bindings.refresh()
	await Promise.all([first, second])
	expect(one.link).not.toBeNull()
	expect(two.link).not.toBeNull()
	expect(notes.get('Two.md')!.closed).toBe(false)
})

test("a note closed by the server after the pane moved on doesn't unbind the pane's new note", async () => {
	const host = new TextHost('One.md', 'one\n')
	const { bindings, notes } = setup([host], { 'One.md': 'one\n', 'Two.md': 'two\n' })
	await bindings.refresh()
	host.path = 'Two.md'
	host.text = 'two\n'
	await bindings.refresh()
	for (const fn of notes.get('One.md')!.closedFns) fn('hidden')
	expect(host.link?.awareness).toBe(notes.get('Two.md')!.awareness)
})

test("a level that arrives after binding (opened offline) reaches the view: a reader's view turns read-only", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	expect(host.link?.readOnly).toBe(false)
	const note = notes.get('Budget.md')!
	note.level = 'read'
	for (const fn of note.levelFns) fn()
	expect(host.link?.readOnly).toBe(true)
	// A new link object, so a view watching its link (a Svelte `$derived` over it) sees the change.
	expect(host.attached.length).toBe(2)
	expect(host.attached[1]).not.toBe(host.attached[0])
})

test("released at sync stop, the file is merged against the view's last save, not the text agreed when it opened", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.type('a\nb\n')
	host.lastSavedData = 'a\nb\n'
	await Bun.sleep(0)
	bindings.unbindAll()
	expect(notes.get('Budget.md')!.released).toBe(true)
	expect(notes.get('Budget.md')!.base).toBe('a\nb\n')
})

test("released with no save known (the view cleared), the agreed text is the base, never the view's", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	bindings.unbindAll()
	expect(notes.get('Budget.md')!.released).toBe(true)
	expect(notes.get('Budget.md')!.base).toBeUndefined()
})

test("closed by the server, the view's last save is the base too", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.lastSavedData = 'a\n'
	for (const fn of notes.get('Budget.md')!.closedFns) fn('hidden')
	expect(notes.get('Budget.md')!.base).toBe('a\n')
})

test("a view closed: its note is told what Obsidian last saved from it, also what it saves as it closes, never another note's", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.lastSavedData = 'a\nb\n'
	bindings.fileSaved('Budget.md')
	hosts.length = 0
	await bindings.refresh()
	const { saved } = notes.get('Budget.md')!
	expect(saved!()).toBe('a\nb\n')
	host.lastSavedData = 'a\nb\nc\n'
	bindings.fileSaved('Other.md')
	expect(saved!()).toBe('a\nb\n')
	bindings.fileSaved('Budget.md')
	// (Unloaded, it holds none any more, then another note's.)
	host.lastSavedData = null
	bindings.fileSaved('Budget.md')
	expect(saved!()).toBe('a\nb\nc\n')
	host.path = 'Other.md'
	host.lastSavedData = 'other\n'
	bindings.fileSaved('Budget.md')
	expect(saved!()).toBe('a\nb\nc\n')
})

test("a view closed that saved nothing since it was bound: what it had loaded; one that can't say (a PDF): not known", async () => {
	for (const [loaded, says] of [['a\n', 'a\n'], [undefined, undefined]] as const) {
		const host = new TextHost('Budget.md', 'a\n')
		host.lastSavedData = loaded as never
		const hosts = [host]
		const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
		await bindings.refresh()
		host.lastSavedData = null
		bindings.fileSaved('Budget.md')
		hosts.length = 0
		await bindings.refresh()
		expect(notes.get('Budget.md')!.saved!()).toBe(says)
	}
})

test('a renamed note keeps its view bound: never closed (written over the file) for having "moved"', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes, opened } = setup([host], { 'Budget.md': 'a\n', 'Plans/Budget.md': 'a\n' })
	await bindings.refresh()
	const link = host.link
	host.path = 'Plans/Budget.md'
	bindings.fileRenamed('Budget.md', 'Plans/Budget.md')
	await bindings.refresh()
	expect(notes.get('Budget.md')!.closed).toBe(false)
	expect(notes.get('Budget.md')!.released).toBe(false)
	expect(host.link).toBe(link)
	expect(opened).toEqual(['Budget.md'])
	// A folder renamed around it moves it too; a folder whose name only starts the same doesn't.
	host.path = 'Old/Budget.md'
	bindings.fileRenamed('Plans', 'Old')
	bindings.fileRenamed('Ol', 'Other')
	await bindings.refresh()
	expect(host.link).toBe(link)
	expect(notes.get('Budget.md')!.closed).toBe(false)
})

test("closed by the server after the view moved on (no refresh yet): released against the agreed text, never the other note's save", async () => {
	const host = new TextHost('One.md', 'one\n')
	const { bindings, notes } = setup([host], { 'One.md': 'one\n' })
	await bindings.refresh()
	host.path = 'Two.md'
	host.text = 'two\n'
	host.lastSavedData = 'two\n'
	for (const fn of notes.get('One.md')!.closedFns) fn('deleted')
	expect(notes.get('One.md')!.released).toBe(true)
	expect(notes.get('One.md')!.base).toBeUndefined()
})

/** A host waiting for what it must take in before it lets go, and the call that ends the wait. */
function settlingHost(path: string, text: string) {
	const host = new TextHost(path, text)
	let settle = () => {}
	host.settling = new Promise<void>((resolve) => (settle = resolve))
	return { host, settle }
}

test('a view closed while it waits for what it must take in first stays bound until it did, and its text then is sent', async () => {
	const { host, settle } = settlingHost('Budget.md', 'a\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	hosts.length = 0
	await bindings.refresh()
	await bindings.refresh()
	const note = notes.get('Budget.md')!
	expect(note.closed).toBe(false)
	expect(host.link).not.toBeNull()
	// (It took in the change it waited for, its own edits carried through it.)
	host.text = 'a\ncarried\n'
	host.settling = null
	settle()
	await Bun.sleep(0)
	expect(note.text.toString()).toBe('a\ncarried\n')
	expect(note.closed).toBe(true)
	expect(host.link).toBeNull()
	expect(host.attached.filter((link) => link === null)).toHaveLength(1)
})

test('sync stopping lets such a view go at once, with what it has: nothing waits on a plugin unloading', async () => {
	const { host } = settlingHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.text = 'a\ntyped\n'
	bindings.unbindAll()
	expect(notes.get('Budget.md')!.released).toBe(true)
	expect(notes.get('Budget.md')!.text.toString()).toBe('a\ntyped\n')
	expect(host.link).toBeNull()
})

test('the server closing the note under such a view lets it go at once', async () => {
	const { host } = settlingHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	for (const fn of notes.get('Budget.md')!.closedFns) fn('hidden')
	expect(host.link).toBeNull()
	expect(notes.get('Budget.md')!.released).toBe(true)
})

test('a view let go sends what it held back with its last send (`liveLeaving`), before the note closes', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.liveLeaving = () => {
		host.text = 'a\nheld back\n'
	}
	hosts.length = 0
	await bindings.refresh()
	expect(notes.get('Budget.md')!.text.toString()).toBe('a\nheld back\n')
	expect(notes.get('Budget.md')!.closed).toBe(true)
})

test('a renamed note keeps its edits flowing both ways: what is typed after the rename is sent, and what arrives is taken in', async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
	await bindings.refresh()
	host.path = 'Costs.md'
	bindings.fileRenamed('Budget.md', 'Costs.md')
	host.type('a\nb\n')
	await Bun.sleep(0)
	const note = notes.get('Budget.md')!
	expect(note.text.toString()).toBe('a\nb\n')
	note.text.insert(0, 'z')
	expect(host.text).toBe('za\nb\n')
	await bindings.refresh()
	expect(note.closed).toBe(false)
})

test('a view closing while it waits is told of a rename (Obsidian sends it no onRename), so what arrives and what it sends still flow', async () => {
	const { host, settle } = settlingHost('Budget.md', 'a\n')
	// (As a sheet view: it names its file only while what it shows is that file, which a rename it isn't told of breaks.)
	let shown = 'Budget.md'
	host.liveFile = () => (host.path === shown ? host.path : null)
	host.liveRenamed = (path) => {
		shown = path
	}
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	hosts.length = 0
	await bindings.refresh()
	host.path = 'Costs.md'
	bindings.fileRenamed('Budget.md', 'Costs.md')
	const note = notes.get('Budget.md')!
	note.text.insert(0, 'z')
	expect(host.text).toBe('za\n')
	host.text = 'za\ncarried\n'
	host.settling = null
	settle()
	await Bun.sleep(0)
	expect(note.text.toString()).toBe('za\ncarried\n')
	expect(note.closed).toBe(true)
})

test("a view is let go only after its note: the note's close sends the last edits before the device's awareness changes", async () => {
	const host = new TextHost('Budget.md', 'a\n')
	const hosts = [host]
	const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
	await bindings.refresh()
	const seen: boolean[] = []
	const attach = host.liveAttach.bind(host)
	host.liveAttach = (link) => {
		if (!link) seen.push(notes.get('Budget.md')!.closed)
		attach(link)
	}
	hosts.length = 0
	await bindings.refresh()
	expect(seen).toEqual([true])
})

/** A host that advertises its part in the note's awareness, as a spreadsheet view does (`sheetLive`), and clears it when let go. */
class AdvertisingHost extends TextHost {
	liveAttach(link: LiveLink | null) {
		if (link) link.awareness.setLocalStateField('sheetLive', { barrier: 1, writes: true })
		else this.link?.awareness.setLocalStateField('sheetLive', null)
		super.liveAttach(link)
	}
}

test('another pane of the same note here advertises its part again when one lets go: their shared awareness had it cleared', async () => {
	const one = new AdvertisingHost('Budget.md', 'a\n')
	const two = new AdvertisingHost('Budget.md', 'a\n')
	const hosts = [one, two]
	// (Each opening of the note here shares the device's awareness of it.)
	const awareness = new Awareness(new Y.Doc())
	const engine = { openNote: async () => Object.assign(liveNote('a\n'), { awareness }) }
	const app = { workspace: { iterateAllLeaves: (fn: (leaf: { view: unknown }) => void) => hosts.forEach((view) => fn({ view })) } }
	const bindings = new ViewBindings(app as never, () => engine as never)
	await bindings.refresh()
	hosts.splice(0, 1)
	await bindings.refresh()
	expect(one.link).toBeNull()
	expect(two.link?.awareness).toBe(awareness)
	expect(awareness.getLocalState()?.sheetLive).toEqual({ barrier: 1, writes: true })
})

describe('a view that throws stops neither its note\'s letting go, nor another view\'s binding', () => {
	const fails = () => {
		throw new TypeError('put in by a test')
	}
	/** The console's errors are read by the tests, not shown. */
	const quietly = async (act: () => Promise<void>) => {
		const said = spyOn(console, 'error').mockImplementation(() => {})
		try {
			await act()
			for (const call of said.mock.calls) expect(String(call[0])).not.toContain('put in by a test')
			return said.mock.calls.length
		} finally {
			said.mockRestore()
		}
	}

	test('one that throws as it is bound: its opening is released, never written over the file, and the next view is bound', async () => {
		const said = await quietly(async () => {
			const [one, two] = [new TextHost('Budget.md', 'a\n'), new TextHost('Plan.md', 'p\n')]
			const attach = one.liveAttach.bind(one)
			one.liveAttach = (link) => (link ? fails() : attach(link))
			const { bindings, notes } = setup([one, two], { 'Budget.md': 'a\n', 'Plan.md': 'p\n' })
			await bindings.refresh()
			expect(notes.get('Budget.md')).toMatchObject({ released: true, closed: false })
			expect(one.attached).toEqual([null])
			two.type('p\nq\n')
			await Bun.sleep(0)
			expect(notes.get('Plan.md')!.text.toString()).toBe('p\nq\n')
			bindings.unbindAll()
		})
		expect(said).toBe(1)
	})

	test('one that throws as it takes the note\'s text in is bound, and handed the text again', async () => {
		await quietly(async () => {
			const host = new TextHost('Budget.md', 'old\n')
			const incoming = host.liveIncoming.bind(host)
			host.liveIncoming = fails
			const { bindings, notes } = setup([host], { 'Budget.md': 'a\n' })
			await bindings.refresh()
			host.link!.changed()
			await Bun.sleep(0)
			// (Its old text isn't written over the note's.)
			expect(notes.get('Budget.md')!.text.toString()).toBe('a\n')
			host.liveIncoming = incoming
			host.link!.changed()
			await Bun.sleep(0)
			expect(host.text).toBe('a\n')
			bindings.unbindAll()
		})
	})

	test.each(['liveLeaving', 'liveSettling', 'liveText', 'liveAttach'] as const)('one that throws in %s as it is let go: its note is closed, and so is another\'s', async (part) => {
		await quietly(async () => {
			const [one, two] = [new TextHost('Budget.md', 'a\n'), new TextHost('Plan.md', 'p\n')]
			const hosts = [one, two]
			const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n', 'Plan.md': 'p\n' })
			await bindings.refresh()
			one[part] = fails
			hosts.length = 0
			await bindings.refresh()
			for (const path of ['Budget.md', 'Plan.md']) expect(notes.get(path)!.closed).toBe(true)
			expect(two.link).toBeNull()
		})
	})

	test('one whose wait to take in what comes first fails is let go all the same', async () => {
		const host = new TextHost('Budget.md', 'a\n')
		const hosts = [host]
		const { bindings, notes } = setup(hosts, { 'Budget.md': 'a\n' })
		await bindings.refresh()
		host.settling = Promise.reject(new TypeError('put in by a test'))
		hosts.length = 0
		await bindings.refresh()
		await Bun.sleep(0)
		expect(notes.get('Budget.md')!.closed).toBe(true)
		expect(host.link).toBeNull()
	})
})
