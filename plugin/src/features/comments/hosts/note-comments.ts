import type { ChangeSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { MarkdownView, type App } from 'obsidian'
import { applyEdits, type Edit } from '@oxidian/comments/section'
import type OxidianPlugin from '../../../main'
import { writeUntrackedTo } from '../../sync/editor-binding'
import { writeOneStep, writeToEditor } from './note-host'
import { noteStateRefusal } from './note-refusal'

/*
	──────────────────────────────
	   Comments into a note it isn't typed in
	──────────────────────────────
	The one writer for comment lines that reach a note from anywhere but its own note host: a drawing or
	spreadsheet shown inside it (an `oxidian-drawing`/`oxidian-sheet` block, or an embed of a drawing or
	spreadsheet note), claiming comments written before sync, and links following a rename. While the note is
	open in an editor they go in through the note host's own writer (`writeToEditor`), never as an ordinary
	edit: Ctrl+Z in the note (CodeMirror's history, or Yjs's with sync on) must not take back a reply, nor a new
	thread's section and leave a collaborator's line behind as visible JSON (Docs/Comments (design).md → Undo).
	Only when no editor shows the note are they written on disk, and never into sync's placeholder of it.

	→ KEY: a write is outside the note's undo, except a block's new or deleted thread (`anchor`): its pin or
	  cell and its lines are then ONE undo step, as a note's own comment is (`writeOneStep`).
	→ GOTCHA: an ordinary `editor.replaceRange` enters both histories, and `vault.process` on a note open in an
	  editor reaches it as Obsidian's own external change, an undoable one again. Its whole-line edits are lost
	  too: what reaches a bound editor is Obsidian's re-diff of the file, which can splice mid-line.
	→ GOTCHA: a note sync keeps on demand is only a placeholder here (its frontmatter). Written into, sync merges
	  the write below the real text when it comes down, so the lines land in a second section nobody reads.
	  Sync's record of a placeholder lags a move until its queue gets to it, so the queue is asked too then,
	  and only then (`wholeOnDevice`): a Send never waits behind unrelated uploads and downloads.
*/

/** What sync's files on demand answer for a write (the plugin's `SyncEngine`). */
export interface OnDemandEngine {
	/** Non-null when the path is only sync's placeholder on this device (as sync's record has it now). */
	placeholderOf(path: string): unknown
	/** Whether work in sync's queue may still make the path a placeholder (a move to it, a clearing pass). */
	placeholderMayChange(path: string): boolean
	/** Downloads a placeholder in sync's own queue, after what is queued; resolves false when it couldn't. */
	downloadNow(path: string): Promise<boolean>
}

/** What writing into a note needs from the plugin: its app, and sync's bound editors and engine when sync runs. */
export type NoteCommentsPlugin = Pick<OxidianPlugin, 'app'> & {
	sync?: { bindings: Pick<OxidianPlugin['sync']['bindings'], 'writeUntracked' | 'startUndoStep'>; engine?: OnDemandEngine | null } | null
}

/** A note is only sync's placeholder on this device (on demand), and couldn't be downloaded: nothing was written. */
export class NotOnDevice extends Error {
	constructor(readonly path: string) {
		super(`${path} isn't downloaded on this device (sync keeps it on demand), so comments can't be written into it. Open it while online, then try again.`)
		this.name = 'NotOnDevice'
	}
}

/**
 * @description Whether the file at `path` is whole on this device, so it may be written on disk: true without
 *   sync. A placeholder sync's record shows is not. Only while queued work may still change that record for this
 *   path (`placeholderMayChange`: a move to it, a clearing pass) is sync's queue asked (`downloadNow`, which
 *   answers after that work and downloads the file if it made it a placeholder), and the record read again
 *   after; otherwise the record is the answer, and nothing waits behind the queue.
 * @returns false when it is a placeholder (or couldn't be downloaded): it must not be written
 */
export async function wholeOnDevice(engine: OnDemandEngine | null | undefined, path: string): Promise<boolean> {
	if (!engine) return true
	if (engine.placeholderOf(path)) return false
	if (!engine.placeholderMayChange(path)) return true
	if (!(await engine.downloadNow(path))) return false
	return !engine.placeholderOf(path)
}

/**
 * @description Refuses a write on disk into sync's placeholder: for what writes a file outside an editor other
 *   than through `writeNoteComments` (a drawing's or sheet's own save, as a comment's pin or cell, the Reading
 *   view's write).
 * @throws NotOnDevice when no editor shows the note and it isn't whole on this device
 */
export async function ensureWholeOnDevice(plugin: NoteCommentsPlugin, path: string): Promise<void> {
	if (noteEditorOf(plugin.app, path)) return
	if (!(await wholeOnDevice(plugin.sync?.engine, path))) throw new NotOnDevice(path)
}

/** The editor of a Markdown view showing the note at `path` (in any mode), or null when none shows it. */
export function noteEditorOf(app: App, path: string): EditorView | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view
		if (!(view instanceof MarkdownView) || view.file?.path !== path) continue
		const cm = (view.editor as unknown as { cm?: EditorView } | undefined)?.cm
		if (cm) return cm
	}
	return null
}

/**
 * @description Why comments can't be written into the note at `path` as its open editor has it, in the note
 *   host's own words (`noteStateRefusal`): read-only (sync binds a share this person may only read that way),
 *   or ending inside an unclosed code block. Null when it can, or no editor shows it.
 */
export function noteEditorRefusal(app: App, path: string): string | null {
	const cm = noteEditorOf(app, path)
	return cm ? noteStateRefusal(cm.state) : null
}

/** A block's new or deleted thread: the change to its block (its pin or cell) that goes with the lines. */
export interface BlockAnchor {
	kind: 'add' | 'remove'
	/** The block's rewrite against the note's text when applied, or null when the block can't be found in it. */
	edits(text: string): readonly Edit[] | null
}

/**
 * @description Writes comment section edits into the note at `path`: through its open editor when there is one,
 *   on disk otherwise (only when the note is whole on this device: `wholeOnDevice`).
 * @param section - the section edits, worked out against the note's text when they are applied
 * @param anchor - a block's new or deleted thread: its block change goes out with the lines as one undo step
 * @returns the note's text afterwards
 * @throws when its editor refuses (`noteEditorRefusal`), the block or the note can't be found, or `NotOnDevice`;
 *   nothing is written then
 */
export async function writeNoteComments(plugin: NoteCommentsPlugin, path: string, section: (text: string) => readonly Edit[], anchor?: BlockAnchor): Promise<string> {
	const { app } = plugin
	await ensureWholeOnDevice(plugin, path)
	// (Asked again: an editor may have opened the note while sync's queue was asked.)
	const cm = noteEditorOf(app, path)
	if (cm) {
		writeToNoteEditor(plugin, cm, section, anchor)
		return cm.state.doc.toString()
	}

	const file = app.vault.getFileByPath(path)
	if (!file) throw new Error(`${path} can't be found.`)
	let written = ''
	await app.vault.process(file, (text) => {
		const block = anchor ? anchor.edits(text) : []
		if (!block) throw new Error(blockGone)
		const withBlock = applyEdits(text, block)
		return (written = applyEdits(withBlock, section(withBlock)))
	})
	return written
}

/** Why a block's anchor couldn't be written: the block isn't in the note any more. */
const blockGone = "This block can't be found in the note any more, so its comment wasn't saved."

/** Writes into the note's open editor: untracked, or one undo step with a block's anchor. */
function writeToNoteEditor(plugin: NoteCommentsPlugin, cm: EditorView, section: (text: string) => readonly Edit[], anchor: BlockAnchor | undefined): void {
	const refusal = noteStateRefusal(cm.state)
	if (refusal) throw new Error(refusal)
	const bindings = plugin.sync?.bindings
	const ports = {
		writeUntracked: (view: EditorView, edits: Parameters<typeof writeUntrackedTo>[2]) => (bindings ? bindings.writeUntracked(view, edits) : writeUntrackedTo(view, null, edits)),
		startUndoStep: (view: EditorView) => bindings?.startUndoStep(view)
	}
	if (!anchor) {
		writeToEditor(cm, { section, undoable: false }, ports)
		return
	}
	const block = anchor.edits(cm.state.doc.toString())
	if (!block) throw new Error(blockGone)
	const changes: ChangeSpec[] = block.map(({ from, to, insert }) => ({ from, to, insert }))
	writeOneStep(cm, { kind: anchor.kind, changes }, section, ports, (state, blockChanges, edits) => {
		const all = state.changes([...blockChanges, ...edits])
		return [{ changes: all, selection: state.selection.map(all) }]
	})
}
