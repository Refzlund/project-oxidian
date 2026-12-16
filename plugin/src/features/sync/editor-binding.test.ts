import { describe, expect, test } from 'bun:test'
import { MarkdownView, type App } from 'obsidian'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { EditorBindings } from './editor-binding'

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

/** A note's live document, as `openNote` hands it out. */
function liveNote(fileId: string, text: string) {
	const doc = new Y.Doc()
	doc.getText('text').insert(0, text)
	const closed: string[] = []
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
		close: () => void closed.push(fileId)
	}
	return { live: live as unknown as LiveNote, closed, now: () => doc.getText('text').toString() }
}

/** One tab showing `path` with `editorText`, its file holding `diskText`, and the bindings over them. */
function tab(path: string, editorText: string, diskText = editorText) {
	const ed = editor(editorText)
	const disk = new Map([[path, diskText]])
	const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path }, editor: { cm: ed.cm } }) as MarkdownView
	const opened: { path: string; answer: (live: LiveNote | null) => void }[] = []
	const engine = { openNote: (p: string) => new Promise<LiveNote | null>((answer) => opened.push({ path: p, answer })) } as unknown as SyncEngine
	const app = {
		workspace: { getLeavesOfType: () => [{ view }] },
		vault: { adapter: { read: async (p: string) => disk.get(p) ?? Promise.reject(new Error('missing')) } }
	} as unknown as App
	const bindings = new EditorBindings(app, () => engine)
	return { ed, disk, view, opened, bindings }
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
		expect(n.closed).toEqual(['N'])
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
		expect(p.closed).toEqual(['P'])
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
})
