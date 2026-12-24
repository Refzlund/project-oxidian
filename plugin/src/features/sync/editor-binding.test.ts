import { afterEach, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MarkdownView, type App } from 'obsidian'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import type { BindingTimings } from './editor-binding'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

/** What the person was told, in order. */
const told: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		constructor(text: string) {
			told.push(text)
		}
	}
}))

// A real editor needs a DOM: happy-dom's, as globals, before CodeMirror's view is loaded (the bindings load it; the
// level tests run a real editor). The bindings look again on this window's timers.
const window = new Window()
Object.assign(globalThis, {
	window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { EditorBindings } = await import('./editor-binding')
type EditorBindings = InstanceType<typeof EditorBindings>

/*
	The binding's rule: it never writes the editor's text into the note's document. An editor binds only while it
	shows exactly the note's file; with typing not saved yet it waits for the save. Obsidian is a stand-in here (one
	tab, its file on "disk"), the editor a fake that records what is dispatched to it, the engine's `openNote`
	answered by hand.
*/

/** An editor as the bindings reach it: its text, and every change dispatched to it. */
function editor(initial: string) {
	let text = initial
	const changes: { from: number; to: number; insert: string; history: boolean }[] = []
	const cm = {
		// A real state (holding no compartment: the bindings read whether their guard is on from it).
		get state() {
			return EditorState.create({ doc: text })
		},
		dispatch(spec: { changes?: { from: number; to: number; insert: string }; annotations?: { value: unknown }[] }) {
			if (!spec.changes) return
			const { from, to, insert } = spec.changes
			text = text.slice(0, from) + insert + text.slice(to)
			changes.push({ from, to, insert, history: !(spec.annotations ?? []).some((a) => a.value === false) })
		},
		set: (t: string) => void (text = t)
	}
	return { cm, changes, text: () => text }
}

/**
 * A note's live document, as `openNote` hands it out (`doc`: another opening's, to share it). `relayout` gives it
 * new segments, as a split does; `watchers` counts the observers on its segments.
 */
function liveNote(fileId: string, text: string, doc = new Y.Doc()) {
	if (!doc.getText('text').length) doc.getText('text').insert(0, text)
	const closed: string[] = []
	/** What each close is told Obsidian last saved, asked when the note is written (see `LiveNote.close`). */
	const saves: (() => string | undefined)[] = []
	const released: string[] = []
	/** What each release merges against (`undefined`: the agreed text). */
	const bases: (string | undefined)[] = []
	const closedFns: ((reason: string) => void)[] = []
	const levelFns: (() => void)[] = []
	let segments = [doc.getText('text')]
	const layoutFns: (() => void)[] = []
	let watchers = 0
	const counted = (t: Y.Text) => {
		const observe = t.observe.bind(t)
		const unobserve = t.unobserve.bind(t)
		t.observe = (fn) => {
			watchers++
			observe(fn)
		}
		t.unobserve = (fn) => {
			watchers--
			unobserve(fn)
		}
		return t
	}
	counted(segments[0])
	const live = {
		fileId,
		doc,
		text: doc.getText('text'),
		segments: () => segments,
		keys: () => segments.map((_, i) => `${fileId}~${i}`),
		awareness: new Awareness(new Y.Doc()),
		level: 'edit' as const,
		onLayout: (fn: () => void) => void layoutFns.push(fn),
		onClosed: (fn: (reason: string) => void) => void closedFns.push(fn),
		onLevel: (fn: () => void) => void levelFns.push(fn),
		close: (saved: () => string | undefined) => {
			closed.push(fileId)
			saves.push(saved)
		},
		release: (base?: string) => {
			released.push(fileId)
			bases.push(base)
		}
	}
	const relayout = (texts: string[]) => {
		segments = texts.map((t) => {
			const d = new Y.Doc()
			d.getText('text').insert(0, t)
			return counted(d.getText('text'))
		})
		for (const fn of layoutFns) fn()
	}
	return {
		live: live as unknown as LiveNote,
		closed,
		saves,
		released,
		bases,
		/** The server closes the note for this device (deleted, or hidden from this person). */
		serverCloses: (reason = 'deleted') => closedFns.forEach((fn) => fn(reason)),
		/** The server's answer gives a new level. */
		levelChanges: () => levelFns.forEach((fn) => fn()),
		doc,
		relayout,
		segments: () => segments,
		watchers: () => watchers,
		now: () => segments.map((t) => t.toString()).join('')
	}
}

/** A Markdown view showing `path` in `cm`, in editing (`source`) or Reading (`preview`) mode; `mode` switches it. */
function markdownView(path: string, cm: unknown, mode: 'source' | 'preview' = 'source') {
	const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path }, editor: { cm }, mode }) as MarkdownView & {
		mode: 'source' | 'preview'
	}
	view.getMode = () => view.mode
	return view
}

/** Every bindings a test made: stopped after it, so a binding still looking (a mutant's loop) can't outlive it. */
const made: EditorBindings[] = []
afterEach(() => made.splice(0).forEach((bindings) => bindings.unbindAll()))

/** Tabs, each showing a path with an editor text; the files on "disk"; the bindings over them. */
function tabs(files: Record<string, string>, shown: [path: string, editorText: string][], timings?: BindingTimings) {
	const disk = new Map(Object.entries(files))
	const leaves = new WeakMap<object, { view: unknown }>()
	/** A tab's leaf: the same object while the tab is open, whatever its view. */
	const leafOf = (ed: { view: unknown }) => {
		let leaf = leaves.get(ed)
		if (!leaf) leaves.set(ed, (leaf = { get view() { return ed.view } }))
		return leaf
	}
	const eds = shown.map(([path, text]) => {
		const ed = editor(text)
		const view = markdownView(path, ed.cm)
		return { ...ed, view }
	})
	const opened: { path: string; answer: (live: LiveNote | null) => void }[] = []
	/** Notes the person was said to have left (`SyncEngine.noteLeft`), by file id. */
	const left: string[] = []
	let reads = 0
	const engine = {
		openNote: (p: string) => new Promise<LiveNote | null>((answer) => opened.push({ path: p, answer })),
		mayOnlyRead: () => false,
		checkLevel: async () => {},
		noteLeft: (fileId: string) => void left.push(fileId),
		// The notes here are made by `liveNote` with their path's name as their id (`N` for `N.md`).
		pathOfFile: (fileId: string) => `${fileId}.md`
	} as unknown as SyncEngine
	const app = {
		// One leaf per tab for its life, showing whatever view the tab has now (a test swaps it for a PDF's).
		workspace: { getLeavesOfType: () => eds.map(leafOf), iterateAllLeaves: (fn: (leaf: unknown) => void) => eds.forEach((ed) => fn(leafOf(ed))) },
		vault: {
			adapter: {
				read: async (p: string) => {
					reads++
					// A real read is I/O: it lets timers run (a binding looking again in a loop can't starve the test).
					await Bun.sleep(0)
					return disk.get(p) ?? Promise.reject(new Error('missing'))
				}
			}
		}
	} as unknown as App
	const bindings = new EditorBindings(app, () => engine, timings)
	made.push(bindings)
	/** Holds the next read of `path` until the returned function is called. */
	const holdRead = (path: string) => {
		let release = () => {}
		const held = new Promise<void>((resolve) => (release = resolve))
		const read = app.vault.adapter.read.bind(app.vault.adapter)
		;(app.vault.adapter as { read: (p: string) => Promise<string> }).read = async (p) => {
			if (p === path) await held
			return read(p)
		}
		return release
	}
	return { eds, disk, opened, left, bindings, holdRead, reads: () => reads }
}

/** One tab showing `path` with `editorText`, its file holding `diskText`. */
function tab(path: string, editorText: string, diskText = editorText) {
	const t = tabs({ [path]: diskText }, [[path, editorText]])
	return { ...t, ed: t.eds[0], view: t.eds[0].view }
}

/**
 * Lets the bindings' awaits run (a file read, an answer). With the timers in the test's hands (`handTimers`), by
 * turns of the event loop rather than wall time: each read waits one turn (see `tabs`), and a refresh over a few
 * panes takes a handful, so 50 cover any of these tests whatever the machine's load or the runtime's timer order.
 * Otherwise 4 ms, which also lets the bindings' own short timers (2 ms) run.
 * → GOTCHA: 4 ms of wall time was the only bound in the hand-timer tests too, and on a loaded machine a refresh's
 *   reads could still be waiting when the test looked.
 */
let handed = false
const settle = async () => {
	if (!handed) return Bun.sleep(4)
	for (let i = 0; i < 50; i++) await Bun.sleep(0)
}

/** Waits for `ok` (2 s at most): for what a timer does "moments later", whatever the machine's load. */
async function eventually(ok: () => boolean) {
	for (const deadline = Date.now() + 2000; !ok() && Date.now() < deadline; ) await Bun.sleep(2)
	return ok()
}

describe('binding an editor to its note', () => {
	test("an editor showing its file binds: the document's text arrives as one small change, outside the editor's history", async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		// The server added a line the file doesn't have yet.
		const n = liveNote('N', 'zero\none\n')
		t.opened[0].answer(n.live)
		await binding
		expect(n.now()).toBe('zero\none\n')
		expect(t.ed.text()).toBe('zero\none\n')
		expect(t.ed.changes).toEqual([{ from: 0, to: 0, insert: 'zero\n', history: false }])
		expect(n.closed).toEqual([])
	})

	test('typing not saved yet: not bound, nothing written into the document; the save binds it, the document holding it', async () => {
		const t = tab('N.md', 'one\ntyped\n', 'one\n')
		await t.bindings.refresh()
		expect(t.opened).toEqual([])
		// A save of another note changes nothing.
		t.bindings.fileSaved('Other.md')
		await settle()
		expect(t.opened).toEqual([])
		// Obsidian saves; the engine reads the save into the document as any save (here: its answer holds it).
		t.disk.set('N.md', 'one\ntyped\n')
		t.bindings.fileSaved('N.md')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['N.md'])
		const n = liveNote('N', 'zero\none\ntyped\n')
		t.opened[0].answer(n.live)
		await settle()
		expect(t.ed.text()).toBe('zero\none\ntyped\n')
		expect(n.now()).toBe('zero\none\ntyped\n')
	})

	test('typed while the note opened: let go untouched, and bound after the save', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		t.ed.cm.set('one\ntyped while opening\n')
		const n = liveNote('N', 'one\nfrom the server\n')
		t.opened[0].answer(n.live)
		await binding
		// Let go without the document written over the file: its save may already be on the way.
		expect(n.released).toEqual(['N'])
		expect(n.closed).toEqual([])
		expect(n.now()).toBe('one\nfrom the server\n')
		expect(t.ed.text()).toBe('one\ntyped while opening\n')
		t.disk.set('N.md', 'one\ntyped while opening\n')
		t.bindings.fileSaved('N.md')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['N.md', 'N.md'])
	})

	test('a tab switched to another note while the first opened: the first is let go untouched, the second bound', async () => {
		const t = tab('P.md', 'P line\n')
		t.disk.set('Q.md', 'Q other note\n')
		const binding = t.bindings.refresh()
		await settle()
		t.view.file = { path: 'Q.md' } as MarkdownView['file']
		t.ed.cm.set('Q other note\n')
		const p = liveNote('P', 'P line\n')
		t.opened[0].answer(p.live)
		await binding
		expect(p.released).toEqual(['P'])
		expect(p.closed).toEqual([])
		expect(p.now()).toBe('P line\n')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['P.md', 'Q.md'])
	})

	test("a note whose text holds \\r is never bound, so its line breaks are never rewritten", async () => {
		// Obsidian's editor shows the file's breaks as \n; and even an editor holding the very same text isn't bound.
		for (const shown of ['a\nb\n', 'a\r\nb\r\n']) {
			const t = tab('W.md', shown, 'a\r\nb\r\n')
			await t.bindings.refresh()
			t.bindings.fileSaved('W.md')
			await settle()
			expect(t.opened).toEqual([])
			expect(t.ed.changes).toEqual([])
		}
	})

	test('a tab switched while its file was being read: nothing of the first note is opened, the second is bound', async () => {
		const t = tab('P.md', 'P line\n')
		t.disk.set('Q.md', 'Q other note\n')
		const release = t.holdRead('P.md')
		const binding = t.bindings.refresh()
		await settle()
		t.view.file = { path: 'Q.md' } as MarkdownView['file']
		t.ed.cm.set('Q other note\n')
		release()
		await binding
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['Q.md'])
	})

	test("a file that can't be read isn't bound, and nothing fails", async () => {
		const t = tab('Gone.md', 'text\n')
		t.disk.delete('Gone.md')
		await t.bindings.refresh()
		expect(t.opened).toEqual([])
	})

	test('only a save of the waiting note looks again', async () => {
		const t = tab('N.md', 'one\ntyped\n', 'one\n')
		await t.bindings.refresh()
		let looked = 0
		t.bindings.refresh = async () => void looked++
		t.bindings.fileSaved('Other.md')
		expect(looked).toBe(0)
		t.bindings.fileSaved('N.md')
		expect(looked).toBe(1)
	})

	test('a note renamed while its editor waits for a save is bound at the save under its new name', async () => {
		const t = tab('N.md', 'one\ntyped\n', 'one\n')
		await t.bindings.refresh()
		t.disk.delete('N.md')
		t.disk.set('M.md', 'one\n')
		t.view.file = { path: 'M.md' } as MarkdownView['file']
		t.bindings.fileRenamed('N.md', 'M.md')
		await settle()
		expect(t.opened).toEqual([])
		// A new note made under the old name isn't taken for it.
		let looked = 0
		const refresh = t.bindings.refresh.bind(t.bindings)
		t.bindings.refresh = async () => {
			looked++
			return refresh()
		}
		t.bindings.fileSaved('N.md')
		expect(looked).toBe(0)
		t.disk.set('M.md', 'one\ntyped\n')
		t.bindings.fileSaved('M.md')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['M.md'])
	})

	test('a folder renamed while a note in it waits for a save: it waits under its new path, and is looked at at once', async () => {
		const t = tab('F/N.md', 'one\ntyped\n', 'one\n')
		await t.bindings.refresh()
		// Obsidian saves the editor as it moves the file, so the moved file shows the typing.
		t.disk.delete('F/N.md')
		t.disk.set('G/N.md', 'one\ntyped\n')
		t.view.file = { path: 'G/N.md' } as MarkdownView['file']
		t.bindings.fileRenamed('F', 'G')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['G/N.md'])
	})

	test('a folder whose name only starts like the waiting note\'s folder moves nothing', async () => {
		const t = tab('F/N.md', 'one\ntyped\n', 'one\n')
		await t.bindings.refresh()
		let looked = 0
		t.bindings.refresh = async () => void looked++
		t.bindings.fileRenamed('F/N', 'F/M')
		t.bindings.fileRenamed('FF', 'G')
		expect(looked).toBe(0)
		t.bindings.fileSaved('F/N.md')
		expect(looked).toBe(1)
	})

	test('a note not synced yet is tried again shortly, only so many times, then when sync next connects', async () => {
		const t = tabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']], { soonMs: 2, soonTries: 5, openMs: 2, openTries: 3 })
		void t.bindings.refresh()
		let answered = 0
		for (let idle = 0; idle < 20; idle++) {
			await Bun.sleep(2)
			if (t.opened.length <= answered) continue
			idle = 0
			t.opened[answered++].answer(null)
		}
		expect(t.opened).toHaveLength(4)
		expect(t.bindings.waiting).toBe(true)
	})

	test('a bound note whose new level the editor can no longer take is let go, the editor staying on it', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		t.ed.cm.dispatch = () => {
			throw new Error('editor gone')
		}
		n.levelChanges()
		expect(n.released).toEqual(['N'])
		expect(n.closed).toEqual([])
	})

	test('a bound note whose new segments the editor can no longer take is let go, the editor staying on it', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		t.ed.cm.dispatch = () => {
			throw new Error('editor gone')
		}
		n.relayout(['one\n', 'two\n'])
		expect(n.released).toEqual(['N'])
		expect(n.closed).toEqual([])
	})

	test('a note starting with a BOM is never bound (binding would put the BOM into the editor, and the file)', async () => {
		const t = tab('B.md', 'one\n', '\uFEFFone\n')
		await t.bindings.refresh()
		expect(t.opened).toEqual([])
		// Nor one whose document starts with one, while the file doesn't yet.
		const u = tab('U.md', 'one\n')
		const binding = u.bindings.refresh()
		await settle()
		const n = liveNote('U', '\uFEFFone\n')
		u.opened[0].answer(n.live)
		await binding
		expect(n.released).toEqual(['U'])
		expect(u.ed.changes).toEqual([])
	})

	test('a document holding a \\r (CRLF or a lone one) is let go, never bound, while the file has none yet', async () => {
		for (const synced of ['a\r\nb\n', 'a\rb\n']) {
			const t = tab('W.md', 'a\nb\n')
			const binding = t.bindings.refresh()
			await settle()
			const w = liveNote('W', synced)
			t.opened[0].answer(w.live)
			await binding
			expect(w.released).toEqual(['W'])
			expect(t.ed.changes).toEqual([])
		}
	})

	test('a bound note that a change brings a \\r into (lone, or CRLF) is let go, never written over the file', async () => {
		for (const brought of ['two\r', 'two\r\n']) {
			const t = tab('N.md', 'one\n')
			const binding = t.bindings.refresh()
			await settle()
			const n = liveNote('N', 'one\n')
			t.opened[0].answer(n.live)
			await binding
			n.doc.getText('text').insert(4, brought)
			await settle()
			// The editor stays on the note: released, so a later save of it is merged, never overwritten.
			expect(n.released).toEqual(['N'])
			expect(n.closed).toEqual([])
			expect(n.watchers()).toBe(0)
		}
	})

	test('after its segments change, a bound note is still watched for a \\r', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		n.relayout(['one\n', 'two\n'])
		expect(n.released).toEqual([])
		n.segments()[1].insert(4, 'three\r')
		await settle()
		expect(n.released).toEqual(['N'])
	})

	test('a tab switched to another note closes the first (the document written over its file); a rename keeps it bound', async () => {
		const t = tabs({ 'N.md': 'one\n', 'Q.md': 'q\n' }, [['N.md', 'one\n']])
		const view = t.eds[0].view
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		// Renamed (with the folder it's in): still the same note, still bound.
		t.disk.set('Dir/M.md', 'one\n')
		view.file = { path: 'Dir/M.md' } as MarkdownView['file']
		t.bindings.fileRenamed('N.md', 'Dir/M.md')
		await t.bindings.refresh()
		expect(n.closed).toEqual([])
		expect(n.released).toEqual([])
		expect(t.opened).toHaveLength(1)
		// Switched to another note: the editor left it.
		view.file = { path: 'Q.md' } as MarkdownView['file']
		t.eds[0].cm.set('q\n')
		void t.bindings.refresh()
		await settle()
		expect(n.closed).toEqual(['N'])
	})

	test('a pane closed closes its note', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		t.eds.pop()
		await t.bindings.refresh()
		expect(n.closed).toEqual(['N'])
		expect(n.released).toEqual([])
	})
})

describe('leaving a note', () => {
	test("a tab switched to another note hasn't left the first; closing the tab has", async () => {
		const t = tab('A.md', 'a\n')
		void t.bindings.refresh()
		await settle()
		const a = liveNote('A', 'a\n')
		t.opened[0].answer(a.live)
		await settle()
		// Following a link: the same tab shows B.
		t.disk.set('B.md', 'b\n')
		t.view.file = { path: 'B.md' } as MarkdownView['file']
		t.ed.cm.set('b\n')
		void t.bindings.refresh()
		await settle()
		expect(a.closed).toEqual(['A'])
		expect(t.left).toEqual([])
		const b = liveNote('B', 'b\n')
		t.opened.at(-1)!.answer(b.live)
		await settle()

		// The tab closes: both notes it showed are left.
		t.eds.splice(0, 1)
		await t.bindings.refresh()
		expect(t.left.sort()).toEqual(['A', 'B'])
	})

	test('a tab switched to a PDF (a file the note embeds) is still open: the note is left only when the tab closes', async () => {
		const t = tab('A.md', 'a\n')
		void t.bindings.refresh()
		await settle()
		const a = liveNote('A', 'a\n')
		t.opened[0].answer(a.live)
		await settle()
		// The same tab shows a PDF now: no Markdown editor in it, the tab itself still there.
		;(t.eds[0] as { view: unknown }).view = { file: { path: 'Paper.pdf' }, getViewType: () => 'pdf' }
		await t.bindings.refresh()
		expect(a.closed).toEqual(['A'])
		expect(t.left).toEqual([])

		t.eds.splice(0, 1)
		await t.bindings.refresh()
		expect(t.left).toEqual(['A'])
	})

	test('a closed tab leaves no note another tab still shows, bound or not (Reading view)', async () => {
		const t = tabs({ 'A.md': 'a\n' }, [['A.md', 'a\n'], ['A.md', 'a\n']])
		void t.bindings.refresh()
		await settle()
		const a = liveNote('A', 'a\n')
		t.opened[0].answer(a.live)
		await settle()
		for (const o of t.opened.slice(1)) o.answer(liveNote('A', '', a.doc).live)
		await settle()
		// The second tab switches to Reading view: it still shows A, unbound.
		;(t.eds[1].view as MarkdownView & { mode: string }).mode = 'preview'
		await t.bindings.refresh()
		t.eds.splice(0, 1)
		await t.bindings.refresh()
		expect(t.left).toEqual([])
		t.eds.splice(0, 1)
		await t.bindings.refresh()
		expect(t.left).toEqual(['A'])
	})

	test('sync stopping leaves no note', async () => {
		const t = tab('A.md', 'a\n')
		void t.bindings.refresh()
		await settle()
		t.opened[0].answer(liveNote('A', 'a\n').live)
		await settle()
		t.bindings.unbindAll()
		t.bindings.resume()
		t.eds.splice(0, 1)
		await t.bindings.refresh()
		expect(t.left).toEqual([])
	})
})

describe('a note in two panes', () => {
	/** Looks again every 2 ms, for long enough that a loaded machine still gets there. */
	const quick: BindingTimings = { soonMs: 2, soonTries: 500, openMs: 1000, openTries: 10 }

	/**
	 * Pane A bound to the note's document, which holds a change the file doesn't have yet (A not saved); pane B
	 * showing `b`.
	 */
	async function twoPanes(b: string, timings = quick) {
		const t = tabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']], timings)
		void t.bindings.refresh()
		await settle()
		const a = liveNote('N', 'one\nfrom elsewhere\n')
		t.opened[0].answer(a.live)
		await settle()
		expect(t.eds[0].text()).toBe('one\nfrom elsewhere\n')
		const second = editor(b)
		const view = markdownView('N.md', second.cm)
		t.eds.push({ ...second, view })
		return { ...t, a, b: t.eds[1] }
	}

	/** B's opening answered with the shared document; B's text after. */
	async function answerB(t: Awaited<ReturnType<typeof twoPanes>>, at = 1) {
		const b = liveNote('N', '', t.a.doc)
		t.opened[at].answer(b.live)
		await settle()
		return b
	}

	test('a second pane loaded from the file binds at once and gets the change only the document has', async () => {
		const t = await twoPanes('one\n')
		void t.bindings.refresh()
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['N.md', 'N.md'])
		const b = await answerB(t)
		expect(b.released).toEqual([])
		expect(t.b.text()).toBe('one\nfrom elsewhere\n')
		expect(t.a.now()).toBe('one\nfrom elsewhere\n')
	})

	test("a second pane showing the document's text binds at once, though the file trails it", async () => {
		const t = await twoPanes('one\nfrom elsewhere\n')
		void t.bindings.refresh()
		await settle()
		expect(t.opened).toHaveLength(2)
		await answerB(t)
		expect(t.b.text()).toBe('one\nfrom elsewhere\n')
	})

	test('one showing neither is looked at again moments later, never only at a save', async () => {
		const t = await twoPanes('one\nfrom')
		await t.bindings.refresh()
		expect(t.opened).toHaveLength(1)
		// Obsidian copies pane A's text into pane B.
		t.b.cm.set('one\nfrom elsewhere\n')
		expect(await eventually(() => t.opened.length === 2)).toBe(true)
		await answerB(t)
		expect(t.a.now()).toBe('one\nfrom elsewhere\n')
	})

	test('one that changes while it opens is looked at again moments later too', async () => {
		const t = await twoPanes('one\nfrom elsewhere\n')
		void t.bindings.refresh()
		await settle()
		t.b.cm.set('one\nfrom elsew')
		const b = await answerB(t)
		expect(b.released).toEqual(['N'])
		t.b.cm.set('one\nfrom elsewhere\n')
		expect(await eventually(() => t.opened.length === 3)).toBe(true)
	})

	test('panes that never match: one timer at a time, and only so many tries each, then they wait for a save', async () => {
		const timers = handTimers()
		try {
			const t = await twoPanes('mine\n', { ...quick, soonTries: 5 })
			const third = editor('also mine\n')
			t.eds.push({ ...third, view: markdownView('N.md', third.cm) })
			await t.bindings.refresh()
			let rounds = 0
			while (rounds < 50 && (await timers.fire())) {
				rounds++
				// One timer at a time, for both panes.
				expect(timers.pending()).toBeLessThanOrEqual(1)
			}
			// A look per try (and the one finding them out of tries): then nothing more.
			expect(rounds).toBeLessThanOrEqual(6)
			expect(timers.pending()).toBe(0)
			expect(t.opened).toHaveLength(1)
		} finally {
			timers.restore()
		}
	})

	test('sync stopping ends the looking again', async () => {
		const t = await twoPanes('mine\n')
		await t.bindings.refresh()
		const opens = t.opened.length
		t.bindings.unbindAll()
		let looked = 0
		const refresh = t.bindings.refresh.bind(t.bindings)
		t.bindings.refresh = async () => {
			looked++
			return refresh()
		}
		await Bun.sleep(30)
		expect(looked).toBe(0)
		expect(t.opened.length).toBe(opens)
		expect(t.a.released).toEqual(['N'])
	})

	test('a pane due a look soon is not held up by a note waiting longer to be tried again', async () => {
		// → GOTCHA: on wall time this raced: the pane's 2 ms look could open Q again before the test took its count of
		//   opens, so that open was never answered and the look never reached N (bun 1.5 ran it first most times).
		const timers = handTimers()
		try {
			const t = tabs({ 'Q.md': 'q\n', 'N.md': 'one\n' }, [['Q.md', 'q\n'], ['N.md', 'one\n']], { ...quick, openMs: 60_000 })
			void t.bindings.refresh()
			await settle()
			// Q isn't synced yet: tried again in a minute.
			t.opened[0].answer(null)
			await settle()
			expect(timers.delays()).toEqual([60_000])
			const a = liveNote('N', 'one\nfrom elsewhere\n')
			t.opened[1].answer(a.live)
			await settle()
			const second = editor('one\nfrom')
			const view = markdownView('N.md', second.cm)
			t.eds.push({ ...second, view })
			void t.bindings.refresh()
			await settle()
			// Q is looked at too, and not synced yet still.
			t.opened.at(-1)!.answer(null)
			await settle()
			// The second pane doesn't show N's text yet: looked at again soon, not when Q is next due.
			expect(timers.delays()).toEqual([quick.soonMs])
			second.cm.set('one\nfrom elsewhere\n')
			const opens = t.opened.length
			expect(await timers.fire()).toBe(true)
			// The look tries Q first, still not synced, then the pane, which binds.
			expect(t.opened.slice(opens).map((o) => o.path)).toEqual(['Q.md'])
			t.opened.at(-1)!.answer(null)
			await settle()
			expect(t.opened.slice(opens).map((o) => o.path)).toEqual(['Q.md', 'N.md'])
		} finally {
			timers.restore()
		}
	})

	test("a pane's tries start over once it has bound", async () => {
		const timers = handTimers()
		try {
			const t = await twoPanes('one\nfro', { ...quick, soonTries: 5 })
			await t.bindings.refresh()
			// Four of its five tries spent, then it matches and binds.
			for (let i = 0; i < 3; i++) expect(await timers.fire()).toBe(true)
			t.b.cm.set('one\nfrom elsewhere\n')
			expect(await timers.fire()).toBe(true)
			const b = await answerB(t)
			expect(b.released).toEqual([])
			// Its tab moves to another note and back, showing a half-copied text again: five tries are its own again.
			t.b.view.file = { path: 'Q.md' } as MarkdownView['file']
			t.disk.set('Q.md', 'q\n')
			t.b.cm.set('q\n')
			void t.bindings.refresh()
			await settle()
			t.opened.at(-1)!.answer(null)
			await settle()
			t.b.view.file = { path: 'N.md' } as MarkdownView['file']
			t.b.cm.set('one\nfro')
			await t.bindings.refresh()
			let looks = 0
			while (await timers.fire()) {
				// Q's retry is a look too: answered, still not synced.
				for (const o of t.opened) if (o.path === 'Q.md') o.answer(null)
				await settle()
				looks++
			}
			expect(looks).toBeGreaterThanOrEqual(5)
		} finally {
			timers.restore()
		}
	})
})

describe('Reading mode', () => {
	test('a pane in Reading mode never binds; switched to editing it binds under the rule; switched back it is let go', async () => {
		const t = tab('N.md', 'one\n')
		t.view.mode = 'preview'
		void t.bindings.refresh()
		await Bun.sleep(5)
		// Not even its file is read.
		expect(t.reads()).toBe(0)
		expect(t.opened).toEqual([])
		t.view.mode = 'source'
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\nfrom elsewhere\n')
		t.opened[0].answer(n.live)
		await binding
		expect(t.ed.text()).toBe('one\nfrom elsewhere\n')
		t.view.mode = 'preview'
		await t.bindings.refresh()
		// The editor stays on the note (hidden): released, so its later save is merged, never overwritten.
		expect(n.released).toEqual(['N'])
		expect(n.closed).toEqual([])
		// Its view setting the editor back to an older copy reaches nothing.
		t.ed.cm.set('one\n')
		expect(n.now()).toBe('one\nfrom elsewhere\n')
	})

	test('a pane switched to Reading while its note opens is let go, never bound', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		t.view.mode = 'preview'
		const n = liveNote('N', 'one\nfrom elsewhere\n')
		t.opened[0].answer(n.live)
		await binding
		await settle()
		expect(n.released).toEqual(['N'])
		expect(t.ed.changes).toEqual([])
		expect(t.opened).toHaveLength(1)
	})

	test('a pane switched to Reading while its file is read is never opened', async () => {
		const t = tab('N.md', 'one\n')
		const release = t.holdRead('N.md')
		const binding = t.bindings.refresh()
		await settle()
		t.view.mode = 'preview'
		release()
		await binding
		await settle()
		expect(t.opened).toEqual([])
	})

	test('a pane in Reading mode on another note closes the one it left', async () => {
		const t = tabs({ 'N.md': 'one\n', 'Q.md': 'q\n' }, [['N.md', 'one\n']])
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		t.eds[0].view.file = { path: 'Q.md' } as MarkdownView['file']
		t.eds[0].view.mode = 'preview'
		await t.bindings.refresh()
		expect(n.closed).toEqual(['N'])
		expect(t.opened).toHaveLength(1)
	})
})

/**
 * Window timers run by hand: `fire` runs the soonest one still set, and says whether there was one. Restored by
 * `restore`.
 */
function handTimers() {
	const setTimeout = window.setTimeout
	const clearTimeout = window.clearTimeout
	const timers = new Map<number, { at: number; fn: () => void }>()
	let next = 1
	let set = 0
	window.setTimeout = ((fn: () => void, ms = 0) => {
		set++
		timers.set(next, { at: ms, fn })
		return next++
	}) as unknown as typeof window.setTimeout
	window.clearTimeout = ((id: number) => void timers.delete(id)) as unknown as typeof window.clearTimeout
	handed = true
	return {
		pending: () => timers.size,
		/** The delays (ms) of the timers waiting, soonest first. */
		delays: () => [...timers.values()].map((t) => t.at).sort((a, b) => a - b),
		set: () => set,
		async fire() {
			const soonest = [...timers].sort(([, a], [, b]) => a.at - b.at)[0]
			if (!soonest) return false
			timers.delete(soonest[0])
			soonest[1].fn()
			await settle()
			return true
		},
		restore() {
			window.setTimeout = setTimeout
			window.clearTimeout = clearTimeout
			handed = false
		}
	}
}

describe('looking again', () => {
	const timings: BindingTimings = { soonMs: 2, soonTries: 5, openMs: 30, openTries: 1 }

	/** Pane A bound to N (its document ahead of the file); `others` panes of N showing their texts. */
	async function held(timers: ReturnType<typeof handTimers>, ...others: string[]) {
		const t = tabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']], timings)
		void t.bindings.refresh()
		await settle()
		const a = liveNote('N', 'one\nfrom elsewhere\n')
		t.opened[0].answer(a.live)
		await settle()
		for (const text of others) {
			const ed = editor(text)
			t.eds.push({ ...ed, view: markdownView('N.md', ed.cm) })
		}
		expect(timers.pending()).toBe(0)
		return { ...t, a }
	}

	test('tries are counted for each pane: two waiting panes get as many tries each as one alone', async () => {
		const timers = handTimers()
		try {
			const t = await held(timers, 'one\nb', 'one\nc')
			await t.bindings.refresh()
			// The first look and four more: each pane has had all but one of its five.
			for (let i = 0; i < 4; i++) expect(await timers.fire()).toBe(true)
			t.eds[2].cm.set('one\nfrom elsewhere\n')
			expect(await timers.fire()).toBe(true)
			expect(t.opened.map((o) => o.path)).toEqual(['N.md', 'N.md'])
			t.opened[1].answer(liveNote('N', '', t.a.doc).live)
			await settle()
			// Pane B has had all five: no more looks.
			expect(await timers.fire()).toBe(false)
		} finally {
			timers.restore()
		}
	})

	test('a sooner look replaces a later one, which then never runs', async () => {
		const timers = handTimers()
		try {
			const t = tabs({ 'Q.md': 'q\n', 'N.md': 'one\n' }, [['Q.md', 'q\n'], ['N.md', 'one\n']], timings)
			void t.bindings.refresh()
			await settle()
			// Q isn't synced yet: looked at again later (its one retry).
			t.opened[0].answer(null)
			await settle()
			t.opened[1].answer(liveNote('N', 'one\nfrom elsewhere\n').live)
			await settle()
			expect(timers.pending()).toBe(1)
			const ed = editor('one\nfrom elsewhere\n')
			t.eds.push({ ...ed, view: markdownView('N.md', ed.cm) })
			ed.cm.set('one\nfrom')
			void t.bindings.refresh()
			await settle()
			t.opened[2].answer(null)
			await settle()
			// Q's later look gave way to pane B's sooner one.
			expect(timers.pending()).toBe(1)
			ed.cm.set('one\nfrom elsewhere\n')
			expect(await timers.fire()).toBe(true)
			t.opened[3].answer(null)
			await settle()
			expect(t.opened.map((o) => o.path)).toEqual(['Q.md', 'N.md', 'Q.md', 'Q.md', 'N.md'])
		} finally {
			timers.restore()
		}
	})

	test('a note that binds after not being synced yet no longer waits for the next connection', async () => {
		const t = tab('N.md', 'one\n')
		const first = t.bindings.refresh()
		await settle()
		t.opened[0].answer(null)
		await first
		expect(t.bindings.waiting).toBe(true)
		const second = t.bindings.refresh()
		await settle()
		t.opened[1].answer(liveNote('N', 'one\n').live)
		await second
		expect(t.bindings.waiting).toBe(false)
	})
})

describe('sync stopping', () => {
	test('a bind still waiting when sync stops lets go of what it opens, binds nothing, sets no timer', async () => {
		const timers = handTimers()
		try {
			const t = tab('N.md', 'one\n')
			const binding = t.bindings.refresh()
			await settle()
			t.bindings.unbindAll()
			const n = liveNote('N', 'one\nfrom elsewhere\n')
			t.opened[0].answer(n.live)
			await binding
			expect(n.released).toEqual(['N'])
			expect(t.ed.changes).toEqual([])
			// Not synced yet would look again: not once stopped.
			const u = tab('U.md', 'u\n')
			const other = u.bindings.refresh()
			await settle()
			u.bindings.unbindAll()
			u.opened[0].answer(null)
			await other
			expect(timers.set()).toBe(0)
		} finally {
			timers.restore()
		}
	})

	test('a refresh under way at the stop binds no pane after it, and opens nothing more', async () => {
		const t = tabs({ 'N.md': 'one\n', 'Q.md': 'q\n' }, [['N.md', 'one\n'], ['Q.md', 'q\n']])
		const refresh = t.bindings.refresh()
		await settle()
		t.bindings.unbindAll()
		t.opened[0].answer(liveNote('N', 'one\n').live)
		await refresh
		expect(t.opened.map((o) => o.path)).toEqual(['N.md'])
	})

	test('a stop and a start while the file is read: the pane is looked at afresh, and bound', async () => {
		const t = tab('N.md', 'one\n')
		const release = t.holdRead('N.md')
		const refresh = t.bindings.refresh()
		await settle()
		t.bindings.unbindAll()
		t.bindings.resume()
		release()
		await refresh
		expect(await eventually(() => t.opened.length === 1)).toBe(true)
	})

	test('a stop while the file is read: nothing is opened', async () => {
		const t = tab('N.md', 'one\n')
		const release = t.holdRead('N.md')
		const refresh = t.bindings.refresh()
		await settle()
		t.bindings.unbindAll()
		release()
		await refresh
		expect(t.opened).toEqual([])
	})

	test('a bind begun before a stop never binds after the start that follows; its pane is looked at afresh', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		t.bindings.unbindAll()
		t.bindings.resume()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		expect(n.released).toEqual(['N'])
		expect(t.ed.changes).toEqual([])
		await settle()
		expect(t.opened).toHaveLength(2)
	})

	test('stopped, nothing binds until sync starts again', async () => {
		const t = tab('N.md', 'one\n')
		t.bindings.unbindAll()
		await t.bindings.refresh()
		expect(t.opened).toEqual([])
		t.bindings.resume()
		void t.bindings.refresh()
		await settle()
		expect(t.opened).toHaveLength(1)
	})

	test("a pane's tries start over once sync starts again", async () => {
		const timers = handTimers()
		try {
			const t = tabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']], { soonMs: 2, soonTries: 3, openMs: 30, openTries: 1 })
			void t.bindings.refresh()
			await settle()
			const a = liveNote('N', 'one\nfrom elsewhere\n')
			t.opened[0].answer(a.live)
			await settle()
			const ed = editor('one\nb')
			t.eds.push({ ...ed, view: markdownView('N.md', ed.cm) })
			await t.bindings.refresh()
			while (await timers.fire());
			t.bindings.unbindAll()
			// Obsidian saved pane A, which held the document's text.
			t.disk.set('N.md', 'one\nfrom elsewhere\n')
			t.bindings.resume()
			void t.bindings.refresh()
			await settle()
			t.opened[1].answer(liveNote('N', '', a.doc).live)
			await settle()
			// Pane A bound again; pane B, still not showing it, gets its three tries again.
			let looks = 0
			while (await timers.fire()) looks++
			expect(looks).toBe(3)
		} finally {
			timers.restore()
		}
	})
})

describe('letting go of a bound editor that stays on its note', () => {
	/** A pane bound to N, whose document is ahead of Obsidian's last save (`saved`, or none known). */
	async function bound(saved: string | null | undefined) {
		const t = tab('N.md', 'one\n')
		;(t.view as unknown as { lastSavedData?: string | null }).lastSavedData = saved
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\ntwo\n')
		t.opened[0].answer(n.live)
		await binding
		return { ...t, n }
	}

	test("merges the file against what Obsidian last saved from it (the view's `lastSavedData`)", async () => {
		const t = await bound('one\n')
		t.bindings.unbindAll()
		expect(t.n.bases).toEqual(['one\n'])
		expect(t.n.closed).toEqual([])
	})

	test('a view cleared on unloading (no save known, its editor emptied): the agreed text, never the empty editor', async () => {
		const t = await bound('one\n')
		;(t.view as unknown as { lastSavedData: null }).lastSavedData = null
		t.ed.cm.set('')
		t.bindings.unbindAll()
		expect(t.n.bases).toEqual([undefined])
	})

	test("a view already on another note (before the refresh): the agreed text, never that note's save", async () => {
		const t = await bound('one\n')
		t.view.file = { path: 'Q.md' } as MarkdownView['file']
		;(t.view as unknown as { lastSavedData: string }).lastSavedData = 'q\n'
		t.ed.cm.set('q\n')
		t.bindings.unbindAll()
		expect(t.n.bases).toEqual([undefined])
	})

	test('never bound: the agreed text, as any let-go', async () => {
		const t = tab('N.md', 'one\ntyped\n', 'one\n')
		;(t.view as unknown as { lastSavedData: string }).lastSavedData = 'one\n'
		t.disk.set('N.md', 'one\ntyped\n')
		const binding = t.bindings.refresh()
		await settle()
		t.ed.cm.set('one\ntyped more\n')
		const n = liveNote('N', 'one\ntyped\n')
		t.opened[0].answer(n.live)
		await binding
		expect(n.released).toEqual(['N'])
		expect(n.bases).toEqual([undefined])
	})
})

describe('a note the server closes', () => {
	test("a pane that moved on to another note keeps that note: only the closed note's binding is let go", async () => {
		const t = tabs({ 'N.md': 'one\n', 'Q.md': 'q\n' }, [['N.md', 'one\n']])
		const first = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await first
		t.eds[0].view.file = { path: 'Q.md' } as MarkdownView['file']
		t.eds[0].cm.set('q\n')
		const second = t.bindings.refresh()
		await settle()
		const q = liveNote('Q', 'q\n')
		t.opened[1].answer(q.live)
		await second
		n.serverCloses()
		expect(q.released).toEqual([])
		expect(q.closed).toEqual([])
		// Still bound: the next refresh opens nothing.
		await t.bindings.refresh()
		expect(t.opened).toHaveLength(2)
	})

	test('a bound note closed by the server is let go, its editor staying', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		n.serverCloses()
		expect(n.released).toEqual(['N'])
		expect(n.closed).toEqual([])
	})

	test.each([
		['deleted', ['N.md was deleted.']],
		['hidden', ['You no longer have access to N.md.']],
		// Sync says itself whether it's gone or stays.
		['deleted-there', []]
	])('let go of as it was %s: what the person is told', async (reason, says) => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		told.length = 0
		n.serverCloses(reason)
		expect([n.released, told]).toEqual([['N'], says])
	})
})

describe("the note's level", () => {
	/**
	 * A live note in one segment, whose level can change after it was opened (`setLevel`). Its `onLevel` callbacks
	 * stay registered (the engine's own note drops an ended opening's: live-notes.test.ts), so a binding let go is
	 * still called: it must do nothing.
	 */
	function levelNote(text: string, level: 'edit' | 'read' = 'edit') {
		const doc = new Y.Doc()
		const ytext = doc.getText('content')
		ytext.insert(0, text)
		const levelFns: (() => void)[] = []
		const released: string[] = []
		const note = {
			fileId: 'f',
			doc,
			text: ytext,
			segments: () => [ytext],
			keys: () => ['f'],
			onLayout() {},
			onClosed() {},
			onLevel: (fn: () => void) => levelFns.push(fn),
			awareness: new Awareness(new Y.Doc()),
			level,
			close() {},
			release: () => void released.push('f')
		}
		return {
			note,
			released,
			setLevel(level: 'edit' | 'read') {
				note.level = level
				for (const fn of levelFns) fn()
			}
		}
	}

	/** A real editor showing `text` in a Markdown tab on Note.md (its file holds the same), with its bindings. */
	function realTab(text: string, live: ReturnType<typeof levelNote>) {
		const engine = { openNote: async () => live.note, mayOnlyRead: () => false, checkLevel: async () => {} }
		const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path: 'Note.md' }, mode: 'source' }) as MarkdownView & {
			mode: 'source' | 'preview'
		}
		view.getMode = () => view.mode
		const leaf = { view }
		const app = { workspace: { getLeavesOfType: () => [leaf], iterateAllLeaves: (fn: (l: unknown) => void) => fn(leaf) }, vault: { adapter: { read: async () => text } } }
		const bindings = new EditorBindings(app as never, () => engine as never)
		made.push(bindings)
		const cm = new EditorView({ state: EditorState.create({ doc: text, extensions: [bindings.extension()] }), parent: window.document.body as unknown as HTMLElement })
		;(view as unknown as { editor: unknown }).editor = { cm }
		return { bindings, cm, view }
	}

	test("a reader who opened a note offline gets a read-only editor once the server's level arrives", async () => {
		const live = levelNote('Hello\n')
		const { bindings, cm } = realTab('Hello\n', live)
		await bindings.refresh()
		expect(cm.state.readOnly).toBe(false)
		live.setLevel('read')
		expect(cm.state.readOnly).toBe(true)
		// Still bound to the note (not unbound and not bound twice): a change in it reaches the editor.
		live.note.text.insert(0, 'Hi. ')
		expect(cm.state.doc.toString()).toBe('Hi. Hello\n')
		live.setLevel('edit')
		expect(cm.state.readOnly).toBe(false)
		bindings.unbindAll()
		cm.destroy()
	})

	test('a pane bound once the level is known is read-only from the start', async () => {
		const live = levelNote('Hello\n', 'read')
		const { bindings, cm } = realTab('Hello\n', live)
		await bindings.refresh()
		expect(cm.state.readOnly).toBe(true)
		cm.destroy()
	})

	test('let go (switched to Reading) and bound again: the level as it is then; a change while let go reaches nothing', async () => {
		const live = levelNote('Hello\n')
		const { bindings, cm, view } = realTab('Hello\n', live)
		await bindings.refresh()
		view.mode = 'preview'
		await bindings.refresh()
		expect(live.released).toEqual(['f'])
		expect(cm.state.readOnly).toBe(false)
		// The level changes while the pane is in Reading: its old binding's callback does nothing.
		live.setLevel('read')
		expect(cm.state.readOnly).toBe(false)
		view.mode = 'source'
		await bindings.refresh()
		expect(cm.state.readOnly).toBe(true)
		// Bound once, not twice: one more level change, one reconfiguration, and the note's text still arrives.
		live.setLevel('edit')
		expect(cm.state.readOnly).toBe(false)
		live.note.text.insert(0, 'Hi. ')
		expect(cm.state.doc.toString()).toBe('Hi. Hello\n')
		cm.destroy()
	})

	test('a level change after sync stopped (every binding let go) reaches nothing', async () => {
		const live = levelNote('Hello\n')
		const { bindings, cm } = realTab('Hello\n', live)
		await bindings.refresh()
		bindings.unbindAll()
		live.setLevel('read')
		expect(cm.state.readOnly).toBe(false)
		cm.destroy()
	})
})

describe("a reader's editor that isn't bound", () => {
	/*
		An editor that can't bind yet (a note with CRLF or a BOM, typing not saved yet, a second pane waiting) still
		takes typing unless it's read-only; a reader's would then be refused at its save. The engine's `mayOnlyRead`
		says, without opening the note, what the server last said: these use real editors, and a fake engine whose
		answer the test sets.
	*/

	/** Real editors in Markdown tabs over `files`, an engine answering `mayOnlyRead` from `readers`, and the bindings. */
	function readerTabs(files: Record<string, string>, shown: [path: string, editorText: string][], timings?: BindingTimings) {
		const disk = new Map(Object.entries(files))
		const readers = new Set<string>()
		const notes = new Map<string, ReturnType<typeof liveNote>>()
		const opened: string[] = []
		/** The paths `checkLevel` was asked about, in order. */
		const checked: string[] = []
		const engine = {
			openNote: async (path: string) => {
				opened.push(path)
				return notes.get(path)?.live ?? null
			},
			mayOnlyRead: (path: string) => readers.has(path),
			checkLevel: async (path: string) => void checked.push(path)
		}
		const views = shown.map(([path]) => {
			const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path }, mode: 'source' }) as MarkdownView & {
				mode: 'source' | 'preview'
			}
			view.getMode = () => view.mode
			return view
		})
		const leaves = views.map((view) => ({ view }))
		const app = {
			workspace: { getLeavesOfType: () => leaves, iterateAllLeaves: (fn: (l: unknown) => void) => leaves.forEach(fn) },
			vault: { adapter: { read: async (p: string) => disk.get(p) ?? Promise.reject(new Error('missing')) } }
		}
		const bindings = new EditorBindings(app as never, () => engine as never, timings)
		made.push(bindings)
		const cms = shown.map(([, text], i) => {
			const cm = new EditorView({ state: EditorState.create({ doc: text, extensions: [bindings.extension()] }), parent: window.document.body as unknown as HTMLElement })
			;(views[i] as unknown as { editor: unknown }).editor = { cm }
			return cm
		})
		/** Types `text` at the end of editor `i`, as a person would (a user event, not the binding's own change). */
		const type = (i: number, text: string) => cms[i].dispatch({ changes: { from: cms[i].state.doc.length, insert: text }, userEvent: 'input.type' })
		const destroy = () => cms.forEach((cm) => cm.destroy())
		return { disk, readers, notes, opened, checked, bindings, views, cms, type, destroy }
	}

	/**
	 * A live note for `path` holding `text`, at `level`, handed out by the engine from then on. `answered`: whether
	 * the server's answer to opening has come (until then `level` is the default).
	 */
	function serve(t: ReturnType<typeof readerTabs>, path: string, text: string, level: 'read' | 'edit', answered = true) {
		const n = liveNote(path, text)
		;(n.live as { level: string }).level = level
		;(n.live as { answered: boolean }).answered = answered
		t.notes.set(path, n)
		return n
	}

	test('Obsidian loading another note into the tab (a new editor state) keeps a reader read-only', async () => {
		const t = readerTabs({ 'A.md': 'a\r\n', 'B.md': 'b\r\n' }, [['A.md', 'a\n']])
		t.readers.add('A.md')
		t.readers.add('B.md')
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		// As Obsidian's `set(text, clear)`: a fresh state built from the registered extensions, then the refresh.
		;(t.views[0] as unknown as { file: { path: string } }).file = { path: 'B.md' }
		t.cms[0].setState(EditorState.create({ doc: 'b\n', extensions: [t.bindings.extension()] }))
		expect(t.cms[0].state.readOnly).toBe(false)
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		t.destroy()
	})

	test('an editor out of sight for a refresh, back as one that may edit, is writable', async () => {
		const t = readerTabs({ 'W.md': 'a\r\n' }, [['W.md', 'a\n']])
		t.readers.add('W.md')
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		const [view] = t.views.splice(0)
		await t.bindings.refresh()
		t.readers.delete('W.md')
		t.views.push(view)
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(false)
		t.destroy()
	})

	test('an editor that stays unbound asks the engine to check the level; a bound one does not', async () => {
		const t = readerTabs({ 'W.md': 'a\r\n', 'N.md': 'one\n' }, [['W.md', 'a\n'], ['N.md', 'one\n']])
		serve(t, 'N.md', 'one\n', 'edit')
		await t.bindings.refresh()
		await settle()
		expect(t.checked).toEqual(['W.md'])
		t.destroy()
	})

	test('bound before the server answered, a reader stays read-only; once it answers, its level governs', async () => {
		const t = readerTabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']])
		t.readers.add('N.md')
		const n = serve(t, 'N.md', 'one\n', 'edit', false)
		await t.bindings.refresh()
		await settle()
		expect(t.opened).toEqual(['N.md'])
		expect(n.released).toEqual([])
		expect(t.cms[0].state.readOnly).toBe(true)
		// The answer: this person may edit (the engine's `read-only` event brings a refresh, its level not yet learned).
		;(n.live as { answered: boolean }).answered = true
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(false)
		// Still bound: the note's text reaches the editor.
		n.segments()[0].insert(0, 'zero\n')
		expect(t.cms[0].state.doc.toString()).toBe('zero\none\n')
		t.destroy()
	})

	test('a note with CRLF or a BOM is never bound, and is read-only for a reader all the same', async () => {
		for (const file of ['a\r\nb\r\n', '\uFEFFa\nb\n']) {
			const t = readerTabs({ 'W.md': file, 'Mine.md': file }, [['W.md', 'a\nb\n'], ['Mine.md', 'a\nb\n']])
			t.readers.add('W.md')
			await t.bindings.refresh()
			expect(t.opened).toEqual([])
			expect(t.cms[0].state.readOnly).toBe(true)
			// A note this person may edit stays writable.
			expect(t.cms[1].state.readOnly).toBe(false)
			t.destroy()
		}
	})

	test('an editor waiting for its save is read-only for a reader; bound, the level opening gave governs', async () => {
		const t = readerTabs({ 'N.md': 'one\n' }, [['N.md', 'one\ntyped']])
		t.readers.add('N.md')
		await t.bindings.refresh()
		expect(t.opened).toEqual([])
		expect(t.cms[0].state.readOnly).toBe(true)
		// Its save: bound now, and the server's answer to opening (this person may edit, after all) wins.
		t.disk.set('N.md', 'one\ntyped')
		serve(t, 'N.md', 'one\ntyped', 'edit')
		t.bindings.fileSaved('N.md')
		expect(await eventually(() => t.opened.length === 1)).toBe(true)
		await settle()
		expect(t.cms[0].state.readOnly).toBe(false)
		t.destroy()
	})

	test('a second pane waiting while the first holds typing not saved is read-only for a reader', async () => {
		const t = readerTabs({ 'N.md': 'one\n' }, [['N.md', 'one\n'], ['N.md', 'one\nzzz']], { soonMs: 2, soonTries: 3, openMs: 30, openTries: 1 })
		serve(t, 'N.md', 'one\n', 'edit')
		await t.bindings.refresh()
		await settle()
		// The first pane is bound; the second shows neither the file nor the document, and waits.
		expect(t.opened).toEqual(['N.md'])
		expect(t.cms[1].state.readOnly).toBe(false)
		t.readers.add('N.md')
		await t.bindings.refresh()
		expect(t.cms[1].state.readOnly).toBe(true)
		// The bound pane follows its note's own level, not the engine's guess.
		expect(t.cms[0].state.readOnly).toBe(false)
		t.destroy()
	})

	test('follows the level as the engine learns it, both ways', async () => {
		const t = readerTabs({ 'W.md': 'a\r\nb\r\n' }, [['W.md', 'a\nb\n']])
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(false)
		t.readers.add('W.md')
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		t.readers.delete('W.md')
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(false)
		t.destroy()
	})

	test('a bound note let go when a change brings a \\r is read-only for a reader at once, before any refresh', async () => {
		const t = readerTabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']])
		const n = serve(t, 'N.md', 'one\n', 'edit')
		await t.bindings.refresh()
		await settle()
		expect(n.released).toEqual([])
		t.readers.add('N.md')
		n.segments()[0].insert(4, 'two\r\n')
		await settle()
		expect(n.released).toEqual(['N.md'])
		expect(t.cms[0].state.readOnly).toBe(true)
		t.destroy()
	})

	test('sync stopping leaves every editor writable: Oxidian no longer governs the note', async () => {
		const t = readerTabs({ 'W.md': 'a\r\nb\r\n' }, [['W.md', 'a\nb\n']])
		t.readers.add('W.md')
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		t.bindings.unbindAll()
		expect(t.cms[0].state.readOnly).toBe(false)
		// Started again: the next refresh makes it read-only again.
		t.bindings.resume()
		await t.bindings.refresh()
		expect(t.cms[0].state.readOnly).toBe(true)
		t.destroy()
	})
})

describe("what a closed tab's note is told Obsidian last saved from it", () => {
	const saves = (view: MarkdownView, text: string | null) => ((view as unknown as { lastSavedData: string | null }).lastSavedData = text)

	/** A tab bound to N, which Obsidian then saves with `text` (null: unloads instead); `shut` closes it, its view still there. */
	async function bound(text: string | null) {
		const t = tabs({ 'N.md': 'one\n' }, [['N.md', 'one\n']])
		const { view } = t.eds[0]
		saves(view, 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		saves(view, text)
		t.bindings.fileSaved('N.md')
		const shut = async () => {
			t.eds.splice(0, 1)
			await t.bindings.refresh()
			expect(n.closed).toEqual(['N'])
		}
		return { ...t, view, n, shut }
	}

	test('its last save before it closed, though its view, unloaded, no longer says', async () => {
		const t = await bound('one\ntwo\n')
		saves(t.view, null)
		await t.shut()
		expect(t.n.saves[0]()).toBe('one\ntwo\n')
	})

	test('the save Obsidian makes as it closes, landing after the note was let go', async () => {
		const t = await bound('one\ntwo\n')
		await t.shut()
		saves(t.view, 'one\ntwo\nthree\n')
		t.bindings.fileSaved('N.md')
		saves(t.view, null)
		expect(t.n.saves[0]()).toBe('one\ntwo\nthree\n')
	})

	test('its saves after the note was renamed too', async () => {
		const t = await bound('one\ntwo\n')
		t.view.file = { path: 'M.md' } as MarkdownView['file']
		t.bindings.fileRenamed('N.md', 'M.md')
		saves(t.view, 'one\ntwo\nthree\n')
		t.bindings.fileSaved('M.md')
		await t.shut()
		expect(t.n.saves[0]()).toBe('one\ntwo\nthree\n')
	})

	test('never saved since it was bound: the text it had loaded, also once its view is unloaded', async () => {
		const t = await bound(null)
		await t.shut()
		expect(t.n.saves[0]()).toBe('one\n')
	})

	test('never what the view saved of another note, nor a save of another note', async () => {
		const t = await bound('one\ntwo\n')
		await t.shut()
		saves(t.view, 'three\n')
		t.bindings.fileSaved('Q.md')
		expect(t.n.saves[0]()).toBe('one\ntwo\n')
		t.view.file = { path: 'Q.md' } as MarkdownView['file']
		t.bindings.fileSaved('N.md')
		expect(t.n.saves[0]()).toBe('one\ntwo\n')
	})
})
