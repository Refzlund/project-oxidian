import type { EditorView } from '@codemirror/view'
import { editorInfoField, Notice } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { hostOf } from '../../formatting/format-section'
import { writeUntrackedTo } from '../../sync/editor-binding'
import { mountCommentButton } from '../components/comment-button.svelte'
import { openCommentsPanel } from '../components/open-panel'
import { addComment, canAddComment, noteComments, noteHostOf, refreshComments, type NoteCommentsServices } from './note-host'
import { ensureWholeOnDevice } from './note-comments'
import { registerReadingComments } from './reading-host'

/*
	Comments in notes, wired to Obsidian: the Live Preview host in every note's editor, the Reading view hosts,
	"Add comment" in the editor's right-click menu and the command palette, and the "Add comment" button beside
	the format bar's round button (`CommentButton.svelte`, mounted here: tests can't mount Svelte). (Links in comments follow renames from `../index.ts`, which holds the comment index.)
*/

/** Sets up comments in notes. Call after `registerComments` (it uses `plugin.comments`). */
export function registerNoteComments(plugin: OxidianPlugin): void {
	const { app } = plugin
	const ui = plugin.comments
	const settings = () => plugin.settings.data.comments
	const views = new Set<EditorView>()

	const services: NoteCommentsServices = {
		settings,
		gate: (path) => ui.writeGate(path),
		color: (by, name) => ui.authorColor(by, name),
		writeUntracked: (view, edits) => (plugin.sync ? plugin.sync.bindings.writeUntracked(view, edits) : writeUntrackedTo(view, null, edits)),
		startUndoStep: (view) => plugin.sync?.bindings.startUndoStep(view),
		tell: (message) => new Notice(message),
		attach: (host, owner) => {
			views.add(host.view)
			const detach = ui.attach(host, owner)
			return () => {
				views.delete(host.view)
				detach()
			}
		},
		draft: (host, draft) => ui.draft(host, draft),
		open: (host, thread) => ui.open(host, thread),
		hover: (host, thread) => ui.hover(host, thread),
		noteOf: (view) => {
			if (hostOf(view) !== view) return null
			const info = view.state.field(editorInfoField, false) as { file?: { path: string; extension?: string } | null; leaf?: object } | null
			const file = info?.file
			if (!info || !file || file.extension !== 'md') return null
			return { path: file.path, owner: info.leaf ?? info }
		},
		openPanel: () => openCommentsPanel(app, plugin.manifest.id),
		mountButton: (target, on) => mountCommentButton(target, { look: 'round', onadd: on.add, onpanel: on.panel }),
		notePathOf: (state) => {
			const file = (state.field(editorInfoField, false) as { file?: { path: string; extension?: string } | null } | null)?.file
			return file?.extension === 'md' ? file.path : null
		}
	}

	plugin.registerEditorExtension(noteComments(services))

	plugin.registerEvent(
		app.workspace.on('editor-menu', (menu, editor) => {
			const cm = (editor as unknown as { cm?: EditorView }).cm
			if (!cm || !canAddComment(cm, settings())) return
			menu.addItem((item) =>
				item
					.setTitle('Add comment')
					.setIcon('message-square-plus')
					.onClick(() => addComment(cm, services))
			)
		})
	)

	plugin.addCommand({
		id: 'add-comment',
		name: 'Add comment',
		icon: 'message-square-plus',
		editorCheckCallback: (checking, editor) => {
			const cm = (editor as unknown as { cm?: EditorView }).cm
			if (!cm || !noteHostOf(cm) || !settings().enabled) return false
			if (!checking) addComment(cm, services)
			return true
		}
	})

	const remeasureReading = registerReadingComments(plugin, {
		app,
		settings,
		gate: services.gate,
		color: services.color,
		writeUntracked: services.writeUntracked,
		startUndoStep: services.startUndoStep,
		onDevice: (path) => ensureWholeOnDevice(plugin, path),
		attach: (host, owner) => ui.attach(host, owner),
		open: (host, thread) => ui.open(host, thread),
		hover: (host, thread) => ui.hover(host, thread)
	})

	// Settings (side, highlight, on or off) apply to open notes at once.
	plugin.register(
		plugin.settings.onChange(() => {
			for (const view of views) view.dispatch({ effects: refreshComments.of(null) })
			remeasureReading()
		})
	)
}
