import { describe, expect, test } from 'bun:test'
import { MarkdownView, type App } from 'obsidian'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { EditorBindings } from './editor-binding'

// The bindings look again on Obsidian's window timers.
;(globalThis as { window?: unknown }).window ??= globalThis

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
		get state() {
			return { doc: { toString: () => text, length: text.length } }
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

/** A note's live document, as `openNote` hands it out (`doc`: another opening's, to share it). */
function liveNote(fileId: string, text: string, doc = new Y.Doc()) {
	if (!doc.getText('text').length) doc.getText('text').insert(0, text)
	const closed: string[] = []
	const released: string[] = []
	const live = {
		fileId,
		doc,
		text: doc.getText('text'),
		segments: () => [doc.getText('text')],
		keys: () => [fileId],
		awareness: new Awareness(new Y.Doc()),
		level: 'edit' as const,
		onLayout() {},
		onClosed() {},
		close: () => void closed.push(fileId),
		release: () => void released.push(fileId)
	}
	return { live: live as unknown as LiveNote, closed, released, doc, now: () => doc.getText('text').toString() }
}

/** Tabs, each showing a path with an editor text; the files on "disk"; the bindings over them. */
function tabs(files: Record<string, string>, shown: [path: string, editorText: string][]) {
	const disk = new Map(Object.entries(files))
	const eds = shown.map(([path, text]) => {
		const ed = editor(text)
		const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path }, editor: { cm: ed.cm } }) as MarkdownView
		return { ...ed, view }
	})
	const opened: { path: string; answer: (live: LiveNote | null) => void }[] = []
	const engine = { openNote: (p: string) => new Promise<LiveNote | null>((answer) => opened.push({ path: p, answer })) } as unknown as SyncEngine
	const app = {
		workspace: { getLeavesOfType: () => eds.map(({ view }) => ({ view })) },
		vault: { adapter: { read: async (p: string) => disk.get(p) ?? Promise.reject(new Error('missing')) } }
	} as unknown as App
	const bindings = new EditorBindings(app, () => engine)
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
	return { eds, disk, opened, bindings, holdRead }
}

/** One tab showing `path` with `editorText`, its file holding `diskText`. */
function tab(path: string, editorText: string, diskText = editorText) {
	const t = tabs({ [path]: diskText }, [[path, editorText]])
	return { ...t, ed: t.eds[0], view: t.eds[0].view }
}

/** Lets the bindings' awaits run (a file read, an answer). */
const settle = () => Bun.sleep(1)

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
		t.disk.set('M.md', 'one\ntyped\n')
		t.bindings.fileSaved('M.md')
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['M.md'])
	})

	test('a file starting with a BOM binds an editor showing it without one', async () => {
		const t = tab('B.md', 'one\n', '\uFEFFone\n')
		void t.bindings.refresh()
		await settle()
		expect(t.opened.map((o) => o.path)).toEqual(['B.md'])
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

	test('a bound note that a change brings a \\r into is let go (the document then written over the file)', async () => {
		const t = tab('N.md', 'one\n')
		const binding = t.bindings.refresh()
		await settle()
		const n = liveNote('N', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		n.doc.getText('text').insert(4, 'two\r\n')
		await settle()
		expect(n.closed).toEqual(['N'])
	})
})

describe('a note in two panes', () => {
	/** Pane A bound to the note's document, which holds a change the file doesn't have yet; pane B showing `b`. */
	async function twoPanes(b: string) {
		const t = tabs({ 'N.md': 'one\n' }, [
			['N.md', 'one\n'],
			['N.md', b]
		])
		void t.bindings.refresh()
		await settle()
		const a = liveNote('N', 'one\nfrom elsewhere\n')
		t.opened[0].answer(a.live)
		await settle()
		expect(t.eds[0].text()).toBe('one\nfrom elsewhere\n')
		return { ...t, a }
	}

	test("a second pane showing the document's text binds at once, though the file trails it", async () => {
		const t = await twoPanes('one\nfrom elsewhere\n')
		expect(t.opened.map((o) => o.path)).toEqual(['N.md', 'N.md'])
		const b = liveNote('N', '', t.a.doc)
		t.opened[1].answer(b.live)
		await settle()
		expect(b.released).toEqual([])
		expect(t.a.now()).toBe('one\nfrom elsewhere\n')
		expect(t.eds[1].text()).toBe('one\nfrom elsewhere\n')
	})

	test("one not showing it yet is looked at again moments later (Obsidian copies the first pane's text), never at a save", async () => {
		const t = await twoPanes('one\n')
		expect(t.opened).toHaveLength(1)
		// Obsidian copies pane A's text into pane B.
		t.eds[1].cm.set('one\nfrom elsewhere\n')
		await Bun.sleep(80)
		expect(t.opened).toHaveLength(2)
		const b = liveNote('N', '', t.a.doc)
		t.opened[1].answer(b.live)
		await settle()
		expect(t.a.now()).toBe('one\nfrom elsewhere\n')
	})
})
