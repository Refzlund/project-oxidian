import { describe, expect, test } from 'bun:test'
import { MarkdownView, type App } from 'obsidian'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { boundText, EditorBindings } from './editor-binding'

describe('what an editor shows when it binds to its note', () => {
	test('nothing typed beyond the text read in: the synced text', () => {
		expect(boundText('one\n', 'one\n', 'one\ntwo from elsewhere\n')).toEqual({ text: 'one\ntwo from elsewhere\n', typing: false, clash: false })
	})

	test('typing not saved yet is kept, and the server\'s change merges with it', () => {
		expect(boundText('one\n', 'one\ntyped\n', 'one\n')).toEqual({ text: 'one\ntyped\n', typing: true, clash: false })
		expect(boundText('one\ntwo\n', 'zero\none\ntwo\n', 'one\ntwo\nthree\n')).toEqual({ text: 'zero\none\ntwo\nthree\n', typing: true, clash: false })
	})

	test('typing the document already holds is not taken twice', () => {
		expect(boundText('one\n', 'one\ntyped\n', 'one\ntyped\n')).toEqual({ text: 'one\ntyped\n', typing: false, clash: false })
	})

	test('a clash: the synced text, and the caller is told to keep the typing aside', () => {
		expect(boundText('one\n', 'mine\n', 'theirs\n')).toEqual({ text: 'theirs\n', typing: false, clash: true })
	})

	test('line breaks: an editor showing a CRLF note as LF has typed nothing; typing keeps the note\'s CRLF', () => {
		expect(boundText('a\r\nb\r\n', 'a\nb\n', 'a\r\nb\r\n')).toEqual({ text: 'a\r\nb\r\n', typing: false, clash: false })
		// Nor when the server changed the note meanwhile: compared raw, every line would read as edited on both sides.
		expect(boundText('a\r\nb\r\n', 'a\nb\n', 'a\r\nB\r\nc\r\n')).toEqual({ text: 'a\r\nB\r\nc\r\n', typing: false, clash: false })
		expect(boundText('a\r\nb\r\n', 'a\nb\nc\n', 'a\r\nb\r\n')).toEqual({ text: 'a\r\nb\r\nc\r\n', typing: true, clash: false })
		// Mixed breaks can't be kept line by line: the merge's LF stands.
		expect(boundText('a\r\nb\n', 'a\nb\nc\n', 'a\r\nb\n')).toEqual({ text: 'a\nb\nc\n', typing: true, clash: false })
	})
})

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

/** A note's live document, as `openNote` hands it out: `read` is the text it took in from the disk. */
function liveNote(fileId: string, text: string, read = text) {
	const doc = new Y.Doc()
	doc.getText('text').insert(0, text)
	const closed: string[] = []
	const live = {
		fileId,
		read,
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

/** One tab showing `path`, the engine's `openNote` answered by hand, and the bindings over them. */
function tab(path: string, editorText: string) {
	const ed = editor(editorText)
	const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path }, editor: { cm: ed.cm } }) as MarkdownView
	const opened: { path: string; answer: (live: LiveNote | null) => void }[] = []
	const kept: { path: string; text: string }[] = []
	const engine = {
		openNote: (p: string) => new Promise<LiveNote | null>((answer) => opened.push({ path: p, answer })),
		keepConflictCopy: async (p: string, text: string) => {
			kept.push({ path: p, text })
			return `${p} (conflict)`
		}
	} as unknown as SyncEngine
	const app = { workspace: { getLeavesOfType: () => [{ view }] } } as unknown as App
	const bindings = new EditorBindings(app, () => engine)
	return { ed, view, opened, kept, bindings }
}

describe('binding an editor to its note', () => {
	test('a tab switched to another note while the first opened: the first is let go untouched, the second bound', async () => {
		const t = tab('P.md', 'P line\n')
		const binding = t.bindings.refresh()
		await Bun.sleep(0)
		expect(t.opened.map((o) => o.path)).toEqual(['P.md'])
		// The person switches the tab to Q before P's document arrives.
		t.view.file = { path: 'Q.md' } as MarkdownView['file']
		t.ed.cm.set('Q other note\n')
		const p = liveNote('P', 'P line\n')
		t.opened[0].answer(p.live)
		await binding
		expect(p.closed).toEqual(['P'])
		expect(p.now()).toBe('P line\n')
		expect(t.ed.text()).toBe('Q other note\n')
		await Bun.sleep(0)
		expect(t.opened.map((o) => o.path)).toEqual(['P.md', 'Q.md'])
		const q = liveNote('Q', 'Q other note\n')
		t.opened[1].answer(q.live)
		await Bun.sleep(0)
		expect(q.closed).toEqual([])
	})

	test("typing the file didn't have yet goes into the document; the editor only gets the server's change, outside its history", async () => {
		const t = tab('N.md', 'one\ntyped\n')
		const binding = t.bindings.refresh()
		await Bun.sleep(0)
		// Read in from the disk before Obsidian saved the typing; the server added a line meanwhile.
		const n = liveNote('N', 'zero\none\n', 'one\n')
		t.opened[0].answer(n.live)
		await binding
		expect(n.now()).toBe('zero\none\ntyped\n')
		expect(t.ed.text()).toBe('zero\none\ntyped\n')
		// One small change, never the whole text replaced (which would move the cursor and enter undo).
		expect(t.ed.changes).toEqual([{ from: 0, to: 0, insert: 'zero\n', history: false }])
	})

	test('typing that clashes is kept as a conflict copy, and the editor shows the synced text', async () => {
		const t = tab('C.md', 'mine\n')
		const binding = t.bindings.refresh()
		await Bun.sleep(0)
		const c = liveNote('C', 'theirs\n', 'one\n')
		t.opened[0].answer(c.live)
		await binding
		expect(t.kept).toEqual([{ path: 'C.md', text: 'mine\n' }])
		expect(c.now()).toBe('theirs\n')
		expect(t.ed.text()).toBe('theirs\n')
	})
})
