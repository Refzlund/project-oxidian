import { Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { MarkdownView, Notice, type App, type TFile, type WorkspaceLeaf } from 'obsidian'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import * as Y from 'yjs'
import { changeBetween, joinTexts } from '@oxidian/notes'
import { DELETED_THERE, PUT_OVER, type LiveNote, type SyncEngine } from '@oxidian/sync-client'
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
	/** The tab it's bound in: what Obsidian last saved from it is the merge base when it's let go (see `unbind`). */
	view: MarkdownView
	/** What Obsidian last saved from it, or loaded into it, as it was bound or as of the file's last change (see `fileSaved`). */
	saved?: string
	/** Yjs's undo, for a note in one segment; a note in several uses the editor's own. */
	undo: Y.UndoManager | null
	/** Stops watching the note's segments for a `\r` (see the class banner). */
	unwatch?: () => void
}

/** The guard's read-only facet: one value, so the editor's state says whether the guard is on. */
const GUARD = EditorState.readOnly.of(true)

/** What Obsidian last saved from a view, or loaded into it, while it shows the note at `path` (undefined: it can't say). */
function lastSaved(view: MarkdownView, path: string): string | undefined {
	const saved = (view as unknown as { lastSavedData?: string | null }).lastSavedData
	return view.file?.path === path && typeof saved === 'string' ? saved : undefined
}

/** Obsidian's own way of loading a file into a view again: `clear` as it opens the file, not when that changed on the disk. */
interface Loading {
	loadFileInternal?(file: TFile, clear: boolean): Promise<void>
}

/** Obsidian's own way of saving a view: `before` is what it last saved or loaded. (`savePromise`: such a save is under way.) */
interface Saving {
	writeData?(file: TFile, text: string, before: string | null): Promise<void>
	savePromise?: Promise<void> | null
	requestSave?(): void
	lastSavedData?: string | null
	data?: string | null
}

/** Writes a text into a file that still holds what is expected (`VaultFs.replaceText`). */
export type Replaces = (path: string, expected: string, text: string) => Promise<boolean>

/** How often a file is read again that changes while it's asked about (`toLoad`), and how often a view tries to save over one. */
const LOAD_TRIES = 5
/** How long a file that is missing as a view saves it may be away: many programs take the old one away before they put the new one there. */
const AWAY_MS = 200

/** The mark that a file may start with. Obsidian leaves it out as it reads a note, and so it isn't in what a view has loaded. */
const BOM = '\uFEFF'
/** A note never bound (see the class banner): its text holds a `\r`, or starts with a BOM. */
const unbindable = (text: string) => text.includes('\r') || text.startsWith(BOM)
/** A file's text as an editor shows it, and as it goes into a bound note: many programs write all line breaks as `\r\n`. */
const asShown = (text: string) => text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')

/** How the bindings look again at editors that couldn't bind yet (tests shorten them). */
export interface BindingTimings {
	/** How long after a failed try an editor of a note another editor holds is looked at again, and how many times. */
	soonMs: number
	soonTries: number
	/** How long after a note that couldn't be opened (not synced yet, offline) it's tried again, and how many times. */
	openMs: number
	openTries: number
}

const TIMINGS: BindingTimings = { soonMs: 50, soonTries: 40, openMs: 1000, openTries: 10 }

/**
 * Binds every open Markdown editor to its note's Yjs document, with other people's cursors. One compartment per
 * editor state holds the binding, so switching notes in a tab rebinds just that editor.
 *
 * → KEY: binding never writes the editor's text into the document. An editor binds only while it shows exactly
 *   the note's file, or (when another editor already holds the note) exactly its document: either way it holds no
 *   typing of its own, so the document winning, through one minimal change outside the editor's history, loses
 *   nothing. An editor with typing Obsidian hasn't saved yet (or still showing another note) waits: its save goes
 *   through the file, where the engine merges it against the agreed text as it does any save, and the next save or
 *   refresh binds it. (Merging the editor's typing at bind time lost text in four different ways.)
 * → KEY: a second editor of a held note may show the file (Obsidian loads a new pane from the disk) or the
 *   document (Obsidian copies one pane's text into the other on a change); one showing neither is looked at again
 *   moments later, a bounded number of times, then at its save.
 * → KEY: letting a note go: only an editor that LEFT the note (its tab now shows another, or it closed) closes it,
 *   which writes the document over the editor's own last save (another program's is merged). An editor still on the note
 *   releases it: the file is merged as any save, so a save Obsidian makes later is never overwritten by a queued write.
 * → KEY: a pane in Reading mode is never bound, and is let go when it switches to Reading: its editor (hidden, still
 *   holding the text it had) would take the document's text while the view's own copy didn't, and switching back
 *   sets the editor to that copy, a change the binding would write into the document. Switching back binds it
 *   again under the rule above (Obsidian's mode switch is a layout change, so a refresh follows).
 * → KEY: a note whose text holds a `\r` or starts with a BOM is never bound, and is let go if a change brings a
 *   `\r`: the editor shows its line breaks as `\n` and hides the BOM, so live edits would land at shifted places
 *   (and binding would rewrite the file). It syncs through its saves alone; Oxidian never rewrites it (Obsidian's
 *   own saves may).
 * → KEY: a reader's editor is read-only whether or not it's bound. Bound, its note's level says so (`configure`)
 *   once the server answered the opening; until then, and while not bound (never, as above, or waiting to bind),
 *   what the engine last heard of this person's level on the note does (`mayOnlyRead`, which opens nothing; an
 *   editor left unbound has the engine ask the server once a session, `checkLevel`). So typing the server would
 *   refuse is never taken. While sync is stopped, no editor is kept read-only.
 * → KEY: what another program put into the file isn't typing, and never goes into the document before the engine was asked whether it may
 *   (`SyncEngine.mayTakeIn`): another file may have been put there. Obsidian has one place that loads a changed file into a view,
 *   `loadFileInternal`, and it is asked before that (`askBeforeLoading`). Else every editor lets the note go first.
 * → KEY: an edit is then merged into the document (`SyncEngine.takeIn`), which the editor shows, with its cursor and undo as they are. Not loaded by
 *   Obsidian: that puts what isn't saved yet into the program's text, and whatever else that text lacks goes, also what others typed after the
 *   program had read the file. (Only what can't be merged, as no more conflict copies may be made, is loaded so.)
 * → KEY: a bound view saves only over what it last saved or loaded (`savesOverKnown`). Obsidian saves over whatever is there, two seconds after
 *   what was typed, and hears of another program's save a moment after it: one in between was gone. And it tells a view that is just saving nothing
 *   of a change at all: that is looked at once the save is over (`fileSaved`).
 * → KEY: whatever comes into an editor any other way is the person's, and goes on at once. It can't be told by the change itself: Obsidian
 *   writes each letter typed in a canvas card, an embed or a popover of the note into its tab as it writes in what it loads (user event
 *   `set`), also while the tab saves itself, and so it does with an edited property.
 * → GOTCHA: Obsidian replaces an editor's whole state when it loads a note into the tab (and on `clear`): every
 *   compartment is back to its first value. So whether the guard is on is read from the editor's state, never kept.
 */
export class EditorBindings {
	readonly compartment = new Compartment()
	/** Holds the read-only guard (see the class banner); bound to a note the server answered, `compartment` decides. */
	private readonly guardCompartment = new Compartment()
	/** Editors the guard was put on, for sync stopping to let go of (each one's state says whether it still is). */
	private readonly guarded = new Set<EditorView>()
	private readonly bound = new Map<EditorView, Binding>()
	/** Views asked before they load their file again (`askBeforeLoading`), and how to have each as it was. */
	private readonly asking = new Map<MarkdownView, () => void>()
	/** Editors that left their note, while Obsidian may still be making its last save of it (see `fileSaved`). */
	private readonly leaving = new Set<Binding>()
	/**
	 * The notes each tab has had bound (by file id), until the tab itself closes: then the person has left those
	 * still open nowhere (`SyncEngine.noteLeft`). A tab switched to another note, or to a PDF, image or canvas,
	 * hasn't left the first one.
	 * → GOTCHA: keyed by the tab (its leaf), never by the editor: a tab showing a PDF has no Markdown editor, so by
	 *   editor it read as closed, and a note being typed went out the moment someone clicked a file it embeds.
	 */
	private readonly shown = new Map<WorkspaceLeaf, Set<string>>()
	/** The tab each editor is in, as the last refresh found it (for `shown`). */
	private readonly leafOf = new WeakMap<EditorView, WorkspaceLeaf>()
	private readonly pending = new Set<EditorView>()
	private readonly retries = new Map<string, number>()
	/** Notes whose editor holds typing not saved yet: bound at their next save (`fileSaved`). */
	private readonly unsaved = new Set<string>()
	/** Editors of a held note that don't show it yet: tries so far (see `BindingTimings.soonTries`). */
	private soon = new WeakMap<EditorView, number>()
	/** The one look-again timer, and when it fires. */
	private timer: { id: number; at: number } | null = null
	/**
	 * Sync stopped (`unbindAll`) and not started again (`resume`): nothing binds. Nothing is looked at again either:
	 * a bind under way at the stop checks `generation` after each wait, before it could set a timer.
	 */
	private stopped = false
	/** Counts stops: a bind begun before one lets go of what it opened instead of binding it. */
	private generation = 0

	constructor(
		private readonly app: App,
		private readonly engine: () => SyncEngine | null,
		private readonly timings: BindingTimings = TIMINGS,
		/** Left out: views save as Obsidian has them. */
		private readonly replaces?: Replaces
	) {}

	extension(): Extension {
		return [this.compartment.of([]), this.guardCompartment.of([])]
	}

	/** Makes an editor read-only through the guard (`on`) or not, when its state says otherwise. */
	private guard(cm: EditorView, on: boolean): void {
		if (on) this.guarded.add(cm)
		else this.guarded.delete(cm)
		if (on === (this.guardCompartment.get(cm.state) === GUARD)) return
		try {
			cm.dispatch({ effects: this.guardCompartment.reconfigure(on ? GUARD : []) })
		} catch {
			// the editor was already destroyed
			this.guarded.delete(cm)
		}
	}

	/** Matches bindings to what's open now: binds new notes, unbinds closed or switched ones. */
	async refresh(): Promise<void> {
		const engine = this.engine()
		if (this.stopped) return
		const generation = this.generation
		const seen = new Set<EditorView>()
		/** Every note a tab shows now, bound or not (Reading view, waiting to bind). */
		const showing = new Set<string>()
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (!(view instanceof MarkdownView) || !view.file) continue
			const cm = (view.editor as unknown as { cm?: EditorView }).cm
			if (!cm) continue
			seen.add(cm)
			showing.add(view.file.path)
			this.leafOf.set(cm, leaf)
			const current = this.bound.get(cm)
			// Reading mode: the editor stays on the note, hidden (see the class banner).
			if (view.getMode() === 'preview') {
				if (current) this.unbind(cm, current.path !== view.file.path)
				continue
			}
			if (current?.path === view.file.path) {
				// Bound before the server answered: what the engine knew still holds it (see the class banner).
				this.guard(cm, current.live.answered === false && !!engine?.mayOnlyRead(current.path))
				continue
			}
			// The tab shows another note now (a rename keeps the binding's path in step, see `fileRenamed`).
			if (current) this.unbind(cm, true)
			// Not bound, or not yet: a reader's editor is read-only all the same (binding lifts it, see `bind`).
			this.guard(cm, !!engine?.mayOnlyRead(view.file.path))
			if (engine && !this.pending.has(cm)) await this.bind(engine, view, cm, view.file.path)
			if (this.generation !== generation) return
			// (Its tab was closed meanwhile.)
			if (!view.file) continue
			// Left unbound (it can't bind, or waits): the server is asked for its level, once a session.
			if (engine && !this.bound.has(cm) && !this.pending.has(cm)) void engine.checkLevel(view.file.path)
		}
		for (const cm of [...this.bound.keys()]) if (!seen.has(cm)) this.unbind(cm, true)
		for (const cm of [...this.guarded]) if (!seen.has(cm)) this.guarded.delete(cm)
		for (const view of [...this.asking.keys()]) if (![...this.bound.values()].some((b) => b.view === view)) this.asLoaded(view)
		this.tabsClosed(showing)
	}

	/**
	 * Tabs gone (closed, whatever they last showed): the person has left each note one showed, unless a tab still
	 * shows it, here or bound (`showing`, `bound`). Said to the engine, which tells the server (a new note's typing
	 * hold ends).
	 */
	private tabsClosed(showing: Set<string>): void {
		if (!this.shown.size) return
		const engine = this.engine()
		const open = new Set<WorkspaceLeaf>()
		this.app.workspace.iterateAllLeaves((leaf) => void open.add(leaf))
		for (const [leaf, files] of [...this.shown]) {
			if (open.has(leaf)) continue
			this.shown.delete(leaf)
			for (const fileId of files) {
				const path = engine?.pathOfFile(fileId)
				const stillShown = (path && showing.has(path)) || [...this.bound.values()].some((b) => b.live.fileId === fileId)
				if (!stillShown) engine?.noteLeft(fileId)
			}
		}
	}

	/**
	 * A note's file was saved (Obsidian's `modify`): an editor waiting for its typing to be saved binds now, and what
	 * Obsidian saved from a bound one, or one just closed, is kept: its view no longer says once it has unloaded.
	 */
	fileSaved(path: string): void {
		for (const binding of this.leaving) if (binding.view.file?.path !== binding.path) this.leaving.delete(binding)
		for (const binding of [...this.bound.values(), ...this.leaving]) if (binding.path === path) binding.saved = lastSaved(binding.view, path) ?? binding.saved
		for (const { path: at, view } of this.bound.values()) if (at === path) this.lookAfterSaving(view, path)
		if (this.unsaved.delete(path)) void this.refresh()
	}

	/** Has a bound view that is just saving look at its file once that is over: Obsidian didn't tell it of what changed there (see the class banner). */
	private lookAfterSaving(view: MarkdownView, path: string): void {
		const { savePromise } = view as unknown as Saving
		if (!savePromise || !this.replaces) return
		const look = async () => {
			const { file } = view
			if (file?.path === path && [...this.bound.values()].some((b) => b.view === view)) await (view as unknown as Loading).loadFileInternal?.(file, false)
		}
		// RECOVER: a save that failed is told of by Obsidian; and a file that can't be read now is looked at as it's saved next.
		void savePromise.catch(() => undefined).then(look).catch(() => undefined)
	}

	/**
	 * A file or folder was renamed (Obsidian's `rename`): editors bound to a note in it stay bound under its new
	 * path, and one waiting for its save waits under the new path.
	 */
	fileRenamed(from: string, to: string): void {
		const moved = (path: string) => (path === from ? to : path.startsWith(from + '/') ? to + path.slice(from.length) : null)
		for (const binding of this.bound.values()) binding.path = moved(binding.path) ?? binding.path
		const waiting = [...this.unsaved].filter((path) => moved(path) !== null)
		for (const path of waiting) {
			this.unsaved.delete(path)
			this.unsaved.add(moved(path)!)
		}
		if (waiting.length) void this.refresh()
	}

	/** Looks at every unbound editor again in `ms` (one timer for all: an earlier one already set stands). */
	private lookAgain(ms: number): void {
		const at = Date.now() + ms
		if (this.timer && this.timer.at <= at) return
		if (this.timer) window.clearTimeout(this.timer.id)
		const id = window.setTimeout(() => {
			this.timer = null
			void this.refresh()
		}, ms)
		this.timer = { id, at }
	}

	/**
	 * @description An editor that doesn't show what it could bind to: with another editor holding the note, looked
	 *   at again moments later, up to `soonTries` times for this editor; otherwise (or after those) at its next save.
	 */
	private waitToBind(cm: EditorView, path: string, held: boolean): void {
		const tries = (this.soon.get(cm) ?? 0) + 1
		if (held && tries <= this.timings.soonTries) {
			this.soon.set(cm, tries)
			this.lookAgain(this.timings.soonMs)
			return
		}
		this.unsaved.add(path)
	}

	/** Notes whose binding waits (opening found them not synced yet): the next connection tries them again. */
	get waiting(): boolean {
		return this.retries.size > 0
	}

	/**
	 * @description Binds `cm` to the note at `path` when it holds no typing of its own (see the class banner), as long
	 *   as `view` still shows that note: after each wait it looks again, and a tab switched to another note meanwhile
	 *   is let go (and bound to that one by the refresh after).
	 */
	private async bind(engine: SyncEngine, view: MarkdownView, cm: EditorView, path: string): Promise<void> {
		this.pending.add(cm)
		const generation = this.generation
		/** The tab still shows this note, in an editing mode. */
		const here = () => view.file?.path === path && view.getMode() !== 'preview'
		let moved = false
		try {
			// RECOVER: a file that can't be read now isn't bound now; the next refresh tries again.
			const disk = await this.app.vault.adapter.read(path).catch(() => null)
			// Switched away, or sync stopped meanwhile (and maybe started again): looked at afresh.
			if (this.generation !== generation || !here()) {
				moved = true
				return
			}
			if (disk === null || unbindable(disk)) return
			const holder = [...this.bound].find(([other, b]) => other !== cm && b.path === path)?.[1]
			const shows = (text: string) => cm.state.doc.toString() === text
			// Its own typing (not saved yet), or still another note's text (the tab is loading this one): it waits.
			const clean = (doc: string | null) => shows(disk) || (doc !== null && shows(doc))
			if (!clean(holder ? joinTexts(holder.live.segments()) : null)) return this.waitToBind(cm, path, !!holder)
			const live = await engine.openNote(path)
			if (this.generation !== generation || !here()) {
				// Switched to another note (or to Reading) while this one opened: its editor holds that note's text,
				// never this one's. Or sync stopped meanwhile: what it opened is let go.
				moved = true
				live?.release()
				return
			}
			if (!live) {
				// Not synced yet (a brand-new note, a rename still queued, or offline): look again shortly, a few times,
				// and again when sync next connects.
				const tries = (this.retries.get(path) ?? 0) + 1
				this.retries.set(path, tries)
				if (tries <= this.timings.openTries) this.lookAgain(this.timings.openMs)
				return
			}
			const synced = joinTexts(live.segments())
			if (unbindable(synced)) return live.release()
			// Typed while it opened: that typing reaches the document through its save, never through the binding.
			if (!clean(holder ? synced : null)) {
				live.release()
				return this.waitToBind(cm, path, !!holder)
			}
			this.soon.delete(cm)
			const binding: Binding = { path, live, view, saved: lastSaved(view, path), undo: null }
			// Bound: the note's own level decides (`configure`), once the server answered (see the class banner).
			this.guard(cm, live.answered === false && engine.mayOnlyRead(path))
			this.configure(cm, binding)
			this.watchLineBreaks(cm, binding)
			this.retries.delete(path)
			this.bound.set(cm, binding)
			this.askBeforeLoading(view)
			const tab = this.leafOf.get(cm)
			if (tab) this.shown.set(tab, (this.shown.get(tab) ?? new Set()).add(live.fileId))
			// Split or joined (by this device, another, or the server): bind to the new segments.
			live.onLayout(() => {
				if (this.bound.get(cm) !== binding) return
				try {
					this.configure(cm, binding)
					this.watchLineBreaks(cm, binding)
				} catch {
					this.unbind(cm, false)
				}
			})
			// The level can arrive after binding (opened offline, or before the socket connected): a reader's editor
			// turns read-only then, rather than taking typing the server refuses.
			live.onLevel?.(() => {
				if (this.bound.get(cm) !== binding) return
				try {
					this.configure(cm, binding)
				} catch {
					this.unbind(cm, false)
				}
			})
			live.onClosed((reason) => {
				// Its pane moved on to another note meanwhile: that note isn't the one closed.
				if (this.bound.get(cm) !== binding) return
				this.unbind(cm, false)
				// (Bound again to whichever file is there then. One that is new here tells of itself, too: `note-created`.)
				if (reason === PUT_OVER) return this.lookAgain(this.timings.openMs)
				// (Sync says what becomes of it. One that stays is a new note, which is bound as any other: `note-created`.)
				if (reason === DELETED_THERE) return
				new Notice(reason === 'hidden' ? `You no longer have access to ${binding.path}.` : `${binding.path} was deleted.`)
			})
		} finally {
			this.pending.delete(cm)
			if (moved) void this.refresh()
		}
	}

	/** Has `view`, as long as it's bound, load no text of its file that wasn't asked about (see the class banner). */
	private askBeforeLoading(view: MarkdownView): void {
		const loading = view as unknown as Loading
		const load = loading.loadFileInternal
		if (this.asking.has(view) || typeof load !== 'function') return
		const own = Object.hasOwn(loading, 'loadFileInternal')
		const asks = async (file: TFile, clear: boolean, inSave = false) => {
			const { text, had } = (clear ? null : await this.toLoad(view, file, inSave)) ?? { text: null, had: undefined }
			if (text === null) return load.call(view, file, clear)
			if (had !== undefined && (await this.takeIn(view, file, text, had))) return
			// → KEY: reading the file is the first thing Obsidian does in there, and it's given the text that was asked about. So nothing comes
			//   between the answer and the loading: no other change of the file, and no letter typed into an editor that has let the note go,
			//   which would be in no file.
			const { app } = view
			const read = { value: async () => text }
			view.app = Object.create(app, { vault: { value: Object.create(app.vault, { read, cachedRead: read }) } }) as App
			try {
				return load.call(view, file, clear)
			} finally {
				// (Before anything else runs: only the call itself, up to its read, had it.)
				view.app = app
			}
		}
		loading.loadFileInternal = (file, clear) => asks(file, clear)
		const { loadFileInternal } = loading
		const asBefore = this.savesOverKnown(view, (file) => asks(file, false, true))
		this.asking.set(view, () => {
			asBefore()
			if (loading.loadFileInternal !== loadFileInternal) return
			if (own) loading.loadFileInternal = load
			else delete loading.loadFileInternal
		})
	}

	/**
	 * What another program wrote goes into the note's document, which `view` shows, and the view knows that it's in the file.
	 * @returns false: the view isn't bound now, or it couldn't be merged. The view loads it as Obsidian does
	 */
	private async takeIn(view: MarkdownView, file: TFile, text: string, had: string): Promise<boolean> {
		const binding = [...this.bound.values()].find((b) => b.view === view && b.path === file.path)
		if (!binding || !this.replaces) return false
		// (Another pane of the note may have done it by now.)
		if (!this.anotherPaneHas(binding, text) && !(await this.engine()?.takeIn(binding.live.fileId, asShown(text), asShown(had)))) return false
		// → KEY: only now. A tab that closes before has the document written over what it last saved: over this, it would go.
		binding.saved = text
		if (view.file !== file) return true
		const saving = view as unknown as Saving
		saving.lastSavedData = text
		// (The document has more than the file now: it's saved as what is typed.)
		if (view.getViewData() !== asShown(text)) saving.requestSave?.()
		return true
	}

	/**
	 * Has `view`, as long as it's bound, save only over what it knows to be in its file (see the class banner).
	 * @param load - has it take in what is there, from within its save
	 * @returns has it save as Obsidian does again
	 */
	private savesOverKnown(view: MarkdownView, load: (file: TFile) => Promise<void>): () => void {
		const { replaces } = this
		const saving = view as unknown as Saving
		const write = saving.writeData
		if (!replaces || typeof write !== 'function') return () => {}
		const own = Object.hasOwn(saving, 'writeData')
		const saves = async (file: TFile, text: string, before: string | null): Promise<void> => {
			const { path } = file
			const bound = () => [...this.bound.values()].find((b) => b.view === view && b.path === path)
			let mark = ''
			for (let tries = 1; ; tries++) {
				const binding = bound()
				// (Let go of meanwhile: there is another file, whose text the view has by now.)
				if (!binding && tries > 1) return saving.requestSave?.()
				// (As Obsidian has it as it saves.)
				saving.data = saving.lastSavedData = text
				if (!binding || before === null || lastSaved(view, path) === undefined) break
				// → KEY: first of all, with nothing waited for: it goes into Obsidian's file queue. A plugin that reads the note as it hears of the save, to tidy
				//   it, stands behind it there. Before it, it would read the text without what was just typed, and save that.
				const over = mark + before
				const put = () => replaces(path, over, text).catch(() => null)
				// (A file that is away may be back in a moment. It's waited for in this same try, for the tab may be closed by the next one.)
				const wrote = (await put()) || ((await this.isThere(path)) ? await put() : null)
				if (wrote === null) {
					// → KEY: not at once in Obsidian's way, which writes over whatever is there by then: a program that puts a new file in the place of the old
					//   one has both for a moment, and on a busy computer for longer.
					// RECOVER: the disk goes on refusing. Obsidian tries, and tells the person what is wrong.
					if (tries === LOAD_TRIES) break
					saving.lastSavedData = binding.saved = before
					await new Promise((done) => window.setTimeout(done, AWAY_MS / 10))
					continue
				}
				if (wrote) return this.engine()?.savedLive(binding.live.fileId, asShown(before), text)

				// Another program saved it since: that is taken in first, and then what both make of it is saved.
				saving.lastSavedData = binding.saved = before
				// (One that never stops: the next save goes on from here.)
				if (tries === LOAD_TRIES) return saving.requestSave?.()
				const there = await this.app.vault.adapter.read(path).catch(() => null)
				mark = there?.startsWith(BOM) ? BOM : ''
				// (It has that text, as it turns out.)
				if (mark && there === mark + before) continue
				// (Or another pane of the note did, which has the same document.)
				if (there !== null && this.anotherPaneHas(binding, there)) saving.lastSavedData = binding.saved = there
				else await load(file)
				const now = lastSaved(view, path)
				if (now === undefined || now === before) return saving.requestSave?.()
				before = now
				text = view.getViewData()
				if (text === before) return
			}
			await write.call(view, file, text, before)
			const binding = bound()
			if (binding && before !== null) this.engine()?.savedLive(binding.live.fileId, asShown(before), text)
		}
		saving.writeData = saves
		return () => {
			if (saving.writeData !== saves) return
			if (own) saving.writeData = write
			else delete saving.writeData
		}
	}

	/** Whether a file is there, now or in a moment. */
	private async isThere(path: string): Promise<boolean> {
		const { adapter } = this.app.vault
		for (let waited = 0; ; waited += AWAY_MS / 10) {
			if (await adapter.exists(path)) return true
			if (waited >= AWAY_MS) return false
			await new Promise((done) => window.setTimeout(done, AWAY_MS / 10))
		}
	}

	/** Has `view` load its file as Obsidian does. */
	private asLoaded(view: MarkdownView): void {
		this.asking.get(view)?.()
		this.asking.delete(view)
	}

	/**
	 * What a bound view is to load, as its file changed on the disk: asked about, and with the note let go of if it may be another file.
	 * @param inSave - asked from within the view's own save
	 * @returns null when the view isn't bound: it loads its file as ever. `had`: it's another program's edit of this text
	 */
	private async toLoad(view: MarkdownView, file: TFile, inSave: boolean): Promise<{ text: string; had?: string } | null> {
		const { vault } = this.app
		const bound = () => [...this.bound.values()].find((b) => b.view === view && b.path === file.path)
		// → KEY: not while the view saves, unless that is what asks: Obsidian has what it is about to write down as saved by then, and what the file
		//   held before can't be told.
		const read = async () => {
			for (let waited: unknown = null; ; ) {
				// (As Obsidian reads it: a file it is just writing itself is only half there.)
				const text = await ((file as TFile & { saving?: boolean }).saving ? vault.cachedRead(file) : vault.read(file))
				const { savePromise } = view as unknown as Saving
				if (inSave || !this.replaces || !savePromise || savePromise === waited) return text
				await savePromise.catch(() => undefined)
				waited = savePromise
			}
		}
		if (!bound()) return null
		let text = await read()
		for (let tries = 1, asked: string | null = null; ; tries++) {
			const binding = bound()
			const engine = this.engine()
			if (!binding || !engine) return null
			const had = lastSaved(view, binding.path) ?? binding.saved
			// (Its own save, or what it shows already: there is nothing in it that the document lacks.)
			if (text === had || text === view.getViewData()) return { text }
			// Nor is there if another pane of the note saved it, or loaded it just before: this editor has it by the document, with what was
			// typed since. Obsidian takes that for changes of this pane that aren't saved, and would put them in once more: so it's told that
			// the pane has this one. (Not while its own save is being written: that one is newer, and the words in it would come in again.)
			if (this.anotherPaneHas(binding, text)) {
				if (had !== undefined && (view as unknown as { savePromise?: unknown }).savePromise) return { text: had }
				;(view as unknown as { lastSavedData: string }).lastSavedData = text
				return { text }
			}
			if (text === asked) return { text, had }
			if (!(await engine.mayTakeIn(binding.live.fileId, text, had))) return { text }
			// Read again: asking took a moment, and the view's own save may have come meanwhile. (Of a file that is written to all the time, the
			// latest that was asked about will do: the next change is told of as well.)
			if (tries > LOAD_TRIES) return { text, had }
			asked = text
			text = await read()
		}
	}

	/** Whether another editor bound to the same document last saved `text`, or loaded it. */
	private anotherPaneHas(binding: Binding, text: string): boolean {
		return [...this.bound.values()].some((other) => other !== binding && other.path === binding.path && lastSaved(other.view, other.path) === text)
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

	/** Lets the editor go (it stays on the note) as soon as a change, another device's say, brings a `\r` in. */
	private watchLineBreaks(cm: EditorView, binding: Binding): void {
		binding.unwatch?.()
		const texts = binding.live.segments()
		const look = (event: Y.YTextEvent) => {
			if (!event.delta.some((d) => typeof d.insert === 'string' && d.insert.includes('\r'))) return
			// After the change is through: y-codemirror is still handing it to the editor.
			queueMicrotask(() => this.bound.get(cm) === binding && this.unbind(cm, false))
		}
		for (const text of texts) text.observe(look)
		binding.unwatch = () => texts.forEach((text) => text.unobserve(look))
	}

	/**
	 * @description Unbinds `cm`. `left`: the editor no longer shows the note (its tab shows another, or it closed),
	 *   so the document is written over the file; otherwise the editor stays on the note and the note is released,
	 *   so a save Obsidian makes of it later is never overwritten (see the class banner).
	 */
	private unbind(cm: EditorView, left: boolean): void {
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
		if (left) {
			this.leaving.add(binding)
			return binding.live.close(() => binding.saved)
		}
		// Still on the note, not bound now: a reader's editor stays read-only without waiting for a refresh. (Sync
		// stopping lets every guard go after its unbinds: `unbindAll`.)
		this.guard(cm, !!this.engine()?.mayOnlyRead(binding.path))
		// The document holds every change the editor made; what Obsidian last saved from it is the base its file is
		// merged against, so an older save isn't taken for an edit (`lastSavedData`, set by each save and load).
		// → GOTCHA: only while the view still shows this note. A view cleared on unloading holds null (its editor
		//   empty), and one switched to another note holds that note's text until the refresh; either way the agreed
		//   text is the base, never the editor's.
		binding.live.release(lastSaved(binding.view, binding.path))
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

	/**
	 * Sync stops: every editor stays on its note, so each note is released; a bind still under way lets go of what
	 * it opens, and nothing is looked at again until `resume`.
	 */
	unbindAll(): void {
		this.stopped = true
		this.generation++
		for (const cm of [...this.bound.keys()]) this.unbind(cm, false)
		for (const cm of [...this.guarded]) this.guard(cm, false)
		for (const view of [...this.asking.keys()]) this.asLoaded(view)
		// Sync stopping leaves no note: a tab that closes now tells nobody (the holds run out as usual).
		this.shown.clear()
		if (this.timer) window.clearTimeout(this.timer.id)
		this.timer = null
		this.soon = new WeakMap()
	}

	/** Sync started again after `unbindAll`: the next refresh binds. */
	resume(): void {
		this.stopped = false
	}
}
