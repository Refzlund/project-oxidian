import type { EditorView } from '@codemirror/view'
import { MarkdownView, type App } from 'obsidian'
import { applyEdits, type Edit } from '@oxidian/comments/section'
import type OxidianPlugin from '../../main'
import { writeToEditor } from '../comments/hosts/note-host'
import { noteStateRefusal } from '../comments/hosts/note-refusal'
import { writeUntrackedTo } from '../sync/editor-binding'

/*
	──────────────────────────────
	   Comments into a note, from inside it
	──────────────────────────────
	A drawing or spreadsheet shown inside a note (an `oxidian-drawing`/`oxidian-sheet` block, or an embed of
	a drawing or spreadsheet note) keeps its threads in a note's comments section. While that note is open in
	an editor, they go in through the note host's own writer (`writeToEditor`), never as an ordinary edit:
	Ctrl+Z in the note (CodeMirror's history, or Yjs's with sync on) must not take back a reply, nor a new
	thread's section and leave a collaborator's line behind as visible JSON (Docs/Comments (design).md → Undo).
	Only when no editor shows the note are they written on disk.

	→ KEY: every write from here is outside the note's undo, a new thread's and a deleted one's too: their
	  anchor (a pin, a cell) lives in the drawing or the sheet and is undone there, with the thread's lines
	  following it (`thread-undo.ts`).
	→ GOTCHA: an ordinary `editor.replaceRange` (what these hosts did) enters both histories, and `vault.process`
	  on a note open in an editor reaches it as Obsidian's own external change, an undoable one again.
*/

/** What writing into a note needs from the plugin: its app, and sync's bound editors when sync runs. */
export type NoteCommentsPlugin = Pick<OxidianPlugin, 'app'> & { sync?: Pick<OxidianPlugin['sync'], 'bindings'> | null }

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

/**
 * @description Writes comment section edits into the note at `path`, outside its undo: through its open
 *   editor when there is one (`writeToEditor`, as a write that is not undoable), on disk otherwise.
 * @param section - the section edits, worked out against the note's text when they are applied
 * @returns the note's text afterwards
 * @throws when its editor refuses (`noteEditorRefusal`), or the note can't be found (nothing is written then)
 */
export async function writeNoteComments(plugin: NoteCommentsPlugin, path: string, section: (text: string) => readonly Edit[]): Promise<string> {
	const { app } = plugin
	const cm = noteEditorOf(app, path)
	if (cm) {
		const refusal = noteStateRefusal(cm.state)
		if (refusal) throw new Error(refusal)
		const bindings = plugin.sync?.bindings
		writeToEditor(cm, { section, undoable: false }, {
			writeUntracked: (view, edits) => (bindings ? bindings.writeUntracked(view, edits) : writeUntrackedTo(view, null, edits)),
			startUndoStep: (view) => bindings?.startUndoStep(view)
		})
		return cm.state.doc.toString()
	}

	const file = app.vault.getFileByPath(path)
	if (!file) throw new Error(`${path} can't be found.`)
	let written = ''
	await app.vault.process(file, (text) => (written = applyEdits(text, section(text))))
	return written
}
