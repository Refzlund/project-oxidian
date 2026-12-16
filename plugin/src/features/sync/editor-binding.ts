import { Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { MarkdownView, Notice, type App } from 'obsidian'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import * as Y from 'yjs'
import { changeBetween, joinTexts } from '@oxidian/notes'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { segmentsExtension, segmentSyncAnnotation } from './segment-sync'
import { SEGMENT_CURSOR, segmentCursors } from './segment-cursors'

/*
	Comment writes that must stay out of undo (replies, resolves, reopens, edits: Docs/Comments (design).md → Undo)
	go through `writeUntracked`. In a note bound in one segment they are written to the Y.Text with
	`commentsOrigin`, which Yjs's undo manager doesn't track (it tracks yCollab's own origin); yCollab mirrors
	them into the editor with `ySyncAnnotation`, which the extender in `configure` keeps out of the editor's
	history too.
*/

/** The Yjs origin of comment writes kept out of undo: never a tracked origin of any `Y.UndoManager`. */
export const commentsOrigin = { name: 'oxidian.comments' }

/** One edit to a note's text, in the text's offsets before any edit. */
export interface TextEdit {
	from: number
	to: number
	insert: string
}

/**
 * @description Writes `edits` so that neither the editor's undo nor Yjs's undo can take them back. With `ytext`
 *   (the note's one bound segment), through the Y.Text in one Yjs transaction with `commentsOrigin`; without it,
 *   through the editor with `addToHistory` off, user event `oxidian.comments` (a note in several segments, or
 *   no sync).
 * @param cm - the note's editor
 * @param ytext - the Y.Text yCollab binds the editor to, or null
 * @param edits - edits against the editor's text now (the Y.Text holds the same text while bound)
 */
export function writeUntrackedTo(cm: EditorView, ytext: Y.Text | null, edits: readonly TextEdit[]): void {
	if (!edits.length) return
	if (ytext?.doc) {
		// From the end, so each edit's offsets still hold.
		const ordered = [...edits].sort((a, b) => b.from - a.from || b.to - a.to)
		ytext.doc.transact(() => {
			for (const { from, to, insert } of ordered) {
				if (to > from) ytext.delete(from, to - from)
				if (insert) ytext.insert(from, insert)
			}
		}, commentsOrigin)
		return
	}
	cm.dispatch({ changes: [...edits], annotations: Transaction.addToHistory.of(false), userEvent: 'oxidian.comments' })
}

interface Binding {
	path: string
	live: LiveNote
	/** Yjs's undo, for a note in one segment; a note in several uses the editor's own. */
	undo: Y.UndoManager | null
	/** Stops watching the note's segments for a `\r` (see the class banner). */
	unwatch?: () => void
}

/** How many times a few milliseconds apart an editor of a note another editor holds is looked at (see `bind`). */
const SOON_TRIES = 40
const SOON_MS = 50

/**
 * Binds every open Markdown editor to its note's Yjs document, with other people's cursors. One compartment per
 * editor state holds the binding, so switching notes in a tab rebinds just that editor.
 *
 * → KEY: binding never writes the editor's text into the document. An editor binds only while it shows exactly
 *   the note's file (a leading BOM aside); the document then wins, through one minimal change outside the editor's
 *   history. An editor with typing Obsidian hasn't saved yet (or still showing another note) waits: its save goes
 *   through the file, where the engine merges it against the agreed text as it does any save, and the next save or
 *   refresh binds it. (Merging the editor's typing at bind time lost text in four different ways.)
 * → KEY: a second editor of a note another editor holds is compared with the DOCUMENT, not the file (which trails
 *   the document by design): Obsidian copies one pane's text into the other within moments, so it's looked at
 *   again a few milliseconds later rather than at the next save.
 * → KEY: a note whose text holds a `\r` is never bound, and is let go if a change brings one: the editor shows its
 *   line breaks as `\n`, so live edits would land at shifted places. It syncs through its saves alone; Oxidian
 *   never rewrites its breaks (Obsidian's own saves of it may).
 */
export class EditorBindings {
	readonly compartment = new Compartment()
	private readonly bound = new Map<EditorView, Binding>()
	private readonly pending = new Set<EditorView>()
	private readonly retries = new Map<string, number>()
	/** Notes whose editor holds typing not saved yet: bound at their next save (`fileSaved`). */
	private readonly unsaved = new Set<string>()
	/** Notes whose second editor waits to show the document's text: tries so far (see `SOON_TRIES`). */
	private readonly soon = new Map<string, number>()

	constructor(
		private readonly app: App,
		private readonly engine: () => SyncEngine | null
	) {}

	extension(): Extension {
		return this.compartment.of([])
	}

	/** Matches bindings to what's open now: binds new notes, unbinds closed or switched ones. */
	async refresh(): Promise<void> {
		const engine = this.engine()
		const seen = new Set<EditorView>()
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (!(view instanceof MarkdownView) || !view.file) continue
			const cm = (view.editor as unknown as { cm?: EditorView }).cm
			if (!cm) continue
			seen.add(cm)
			const current = this.bound.get(cm)
			if (current?.path === view.file.path) continue
			if (current) this.unbind(cm)
			if (engine && !this.pending.has(cm)) await this.bind(engine, view, cm, view.file.path)
		}
		for (const cm of [...this.bound.keys()]) if (!seen.has(cm)) this.unbind(cm)
	}

	/** A note's file was saved (Obsidian's `modify`): an editor waiting for its typing to be saved binds now. */
	fileSaved(path: string): void {
		if (this.unsaved.delete(path)) void this.refresh()
	}

	/** A file was renamed (Obsidian's `rename`): an editor waiting for its save waits under the new path. */
	fileRenamed(from: string, to: string): void {
		if (!this.unsaved.delete(from)) return
		this.unsaved.add(to)
		void this.refresh()
	}

	/**
	 * @description An editor that doesn't show what it would bind to yet: with another editor holding the note,
	 *   looked at again a few milliseconds later (Obsidian copies that pane's text over), for up to `SOON_TRIES`;
	 *   otherwise (or after those) at its file's next save.
	 */
	private waitToBind(path: string, held: boolean): void {
		const tries = (this.soon.get(path) ?? 0) + 1
		if (held && tries <= SOON_TRIES) {
			this.soon.set(path, tries)
			window.setTimeout(() => void this.refresh(), SOON_MS)
			return
		}
		this.soon.delete(path)
		this.unsaved.add(path)
	}

	/** Notes whose binding waits (opening found them not synced yet): the next connection tries them again. */
	get waiting(): boolean {
		return this.retries.size > 0
	}

	/**
	 * @description Binds `cm` to the note at `path` when it shows exactly the note's file (see the class banner), as
	 *   long as `view` still shows that note: after each wait it looks again, and a tab switched to another note
	 *   meanwhile is let go (and bound to that one by the refresh after).
	 */
	private async bind(engine: SyncEngine, view: MarkdownView, cm: EditorView, path: string): Promise<void> {
		this.pending.add(cm)
		let moved = false
		try {
			// RECOVER: a file that can't be read now isn't bound now; the next refresh tries again.
			const disk = await this.app.vault.adapter.read(path).catch(() => null)
			if (view.file?.path !== path) {
				moved = true
				return
			}
			if (disk === null || disk.includes('\r')) return
			const file = disk.replace(/^\uFEFF/, '')
			const holder = [...this.bound].find(([other, b]) => other !== cm && b.path === path)?.[1]
			// Typing not saved yet, or still another note's text (the tab is loading this one): it waits.
			const shows = (text: string) => cm.state.doc.toString() === text
			if (!shows(holder ? joinTexts(holder.live.segments()) : file)) return this.waitToBind(path, !!holder)
			const live = await engine.openNote(path)
			if (view.file?.path !== path) {
				// Switched to another note while this one opened: its editor holds that note's text, never this one's.
				moved = true
				live?.release()
				return
			}
			if (!live) {
				// Not synced yet (a brand-new note, a rename still queued, or offline): look again shortly, a few times,
				// and again when sync next connects.
				const tries = (this.retries.get(path) ?? 0) + 1
				this.retries.set(path, tries)
				if (tries <= 10) window.setTimeout(() => void this.refresh(), 1000)
				return
			}
			const synced = joinTexts(live.segments())
			if (synced.includes('\r')) return live.release()
			// Typed while it opened: that typing reaches the document through its save, never through the binding.
			if (!shows(holder ? synced : file)) {
				live.release()
				return this.waitToBind(path, !!holder)
			}
			this.soon.delete(path)
			const binding: Binding = { path, live, undo: null }
			this.configure(cm, binding)
			this.watchLineBreaks(cm, binding)
			this.retries.delete(path)
			this.bound.set(cm, binding)
			// Split or joined (by this device, another, or the server): bind to the new segments.
			live.onLayout(() => {
				if (this.bound.get(cm) !== binding) return
				try {
					this.configure(cm, binding)
					this.watchLineBreaks(cm, binding)
				} catch {
					this.unbind(cm)
				}
			})
			live.onClosed((reason) => {
				this.unbind(cm)
				new Notice(reason === 'hidden' ? `You no longer have access to ${path}.` : `${path} was deleted.`)
			})
		} finally {
			this.pending.delete(cm)
			if (moved) void this.refresh()
		}
	}

	/**
	 * A note in one segment: Yjs's binding, with other people's cursors and Yjs's undo (only this person's changes).
	 * A note in several: the segments binding, with the editor's own undo, which records only this person's typing.
	 * Either way, Obsidian's history must not record other people's edits, or its undo would take back their typing.
	 */
	private configure(cm: EditorView, binding: Binding): void {
		const { live } = binding
		binding.undo?.destroy()
		binding.undo = null
		// Unbound first, so nothing the old binding watched sees the editor brought up to date.
		cm.dispatch({ effects: this.compartment.reconfigure([]) })
		const segments = live.segments()
		const c = changeBetween(cm.state.doc.toString(), joinTexts(segments))
		if (c)
			cm.dispatch({
				changes: { from: c.at, to: c.at + c.remove, insert: c.insert },
				annotations: [segmentSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
			})
		let extensions: Extension[]
		if (segments.length === 1) {
			const text = segments[0]
			// Cursors from when the note was in several segments aren't drawn by y-codemirror.
			if (live.awareness.getLocalState()) live.awareness.setLocalStateField(SEGMENT_CURSOR, null)
			binding.undo = new Y.UndoManager(text)
			extensions = [
				yCollab(text, live.awareness, { undoManager: binding.undo }),
				Prec.highest(keymap.of(yUndoManagerKeymap)),
				EditorState.transactionExtender.of((tr) =>
					tr.annotation(ySyncAnnotation) ? { annotations: Transaction.addToHistory.of(false) } : null
				)
			]
			if (live.level === 'read') extensions.push(EditorState.readOnly.of(true))
		} else {
			extensions = [segmentsExtension(() => live.segments(), live.level === 'read'), segmentCursors(() => live.segments(), () => live.keys(), live.awareness)]
		}
		cm.dispatch({ effects: this.compartment.reconfigure(extensions) })
	}

	/** Lets the editor go as soon as a change (another device's, say) brings a `\r` into the note. */
	private watchLineBreaks(cm: EditorView, binding: Binding): void {
		binding.unwatch?.()
		const texts = binding.live.segments()
		const look = () => {
			if (!joinTexts(binding.live.segments()).includes('\r')) return
			// After the change is through: y-codemirror is still handing it to the editor.
			queueMicrotask(() => this.bound.get(cm) === binding && this.unbind(cm))
		}
		for (const text of texts) text.observe(look)
		binding.unwatch = () => texts.forEach((text) => text.unobserve(look))
	}

	private unbind(cm: EditorView): void {
		const binding = this.bound.get(cm)
		if (!binding) return
		binding.unwatch?.()
		this.bound.delete(cm)
		try {
			cm.dispatch({ effects: this.compartment.reconfigure([]) })
		} catch {
			// the editor was already destroyed
		}
		binding.undo?.destroy()
		binding.live.close()
	}

	/** Writes comment edits that stay out of undo, through the note's Y.Text when it is bound in one segment. */
	writeUntracked(cm: EditorView, edits: readonly TextEdit[]): void {
		const binding = this.bound.get(cm)
		const segments = binding?.undo ? binding.live.segments() : []
		writeUntrackedTo(cm, segments.length === 1 ? (segments[0] as Y.Text) : null, edits)
	}

	/** Ends Yjs's current undo step for the note, so the next write is a step of its own (a new comment). */
	startUndoStep(cm: EditorView): void {
		this.bound.get(cm)?.undo?.stopCapturing()
	}

	unbindAll(): void {
		for (const cm of [...this.bound.keys()]) this.unbind(cm)
	}
}
