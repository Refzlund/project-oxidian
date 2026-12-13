import { Notice, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { confirmChoice } from '../../../shared/confirm-choice'
import type { DrawingSession } from '../../drawings/session.svelte'
import { registerPdfViewExtension, type PdfViewContext, type PdfViewExtension } from '../../pdf/view/extensions'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import { watch } from '../../pdf/view/watch.svelte'
import { PdfCommentHost } from './pdf-host'

/*
	──────────────────────────────
	   Comments in the PDF view, wired
	──────────────────────────────
	The PDF view's comments host (`pdf-host.ts`), added through the PDF view's extension API: the editor's own
	*Comment* tool and Shift+C (`editorComments`), the selection pop-up's *Comment* (`onComment`, offered while
	the Comments setting is on), threads in *Save a copy* (`exportComments`), and what follows the view in
	`mount`: the PDF shown, the pages' places, the Alt key, and Ctrl/Cmd+Z for the pins.

	→ KEY: registered BEFORE `registerPdf` (`start.ts`), as every view extension must be; the comments UI
	  (`plugin.comments`) is set up after it, so the host asks for it when it needs it, and the mount looks again
	  once the plugin's start has run on.
	→ GOTCHA: Ctrl/Cmd+Z reaches the editor through the view's Obsidian scope, which asks `session.handleShortcut`
	  before any element hears the key (`drawings/session.svelte.ts` `registerShortcuts`), so `ctx.onKey` never
	  sees it. The mount puts the pins' undo in front of that handler (`takeShortcuts`) and puts it back after.
*/

/** The leaf whose view holds the editor; null for an embed edited in place. */
function leafOf(ctx: PdfViewContext): WorkspaceLeaf | null {
	let found: WorkspaceLeaf | null = null
	ctx.app.workspace.iterateAllLeaves((leaf) => {
		if (!found && leaf.view.containerEl.contains(ctx.el)) found = leaf
	})
	return found
}

/** Whether a key went to something being typed in (a comment's reply box, a text box). */
const typing = (doc: Document) => !!(doc.activeElement as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')

/**
 * @description Puts `take` in front of the editor's Ctrl/Cmd shortcuts (`session.handleShortcut`, which the
 *   editor sets while it's shown): asked first, the editor's own handler only when it doesn't take the key.
 * @returns what puts the session's handler back as the editor last set it
 */
export function takeShortcuts(session: Pick<DrawingSession, 'handleShortcut'>, take: (key: string, shift: boolean) => boolean): () => void {
	let inner = session.handleShortcut
	const front = (key: string, shift: boolean) => take(key, shift) || (inner?.(key, shift) ?? false)
	Object.defineProperty(session, 'handleShortcut', {
		configurable: true,
		enumerable: true,
		get: () => front,
		set: (handler: DrawingSession['handleShortcut']) => void (inner = handler)
	})
	return () => Object.defineProperty(session, 'handleShortcut', { configurable: true, enumerable: true, writable: true, value: inner })
}

/**
 * @description The PDF view's comments, as a view extension (see the file's notes).
 * @param plugin - its `comments` (the shared UI) is read when needed, as it is set up after this
 */
export function pdfCommentsExtension(plugin: OxidianPlugin): PdfViewExtension {
	const hosts = new WeakMap<PdfViewContext, PdfCommentHost>()
	const settings = () => plugin.settings.data.comments

	/** The selection pop-up's *Comment*: a new thread's card on the selection, its highlight made when it's sent. */
	const comment = (selection: PdfTextSelection, ctx: PdfViewContext) => hosts.get(ctx)?.commentOn(selection)

	return {
		id: 'comments',
		editorComments: (ctx) => {
			let bare = false
			const host = new PdfCommentHost({
				ui: () => plugin.comments ?? null,
				owner: () => (ctx.embed ? ctx : (leafOf(ctx) ?? ctx)),
				pdf: () => ctx.pdf,
				embed: ctx.embed,
				goTo: (page, top) => ctx.goTo(page, top),
				session: () => ctx.session,
				side: () => settings().side,
				bare: () => bare,
				confirm: (message, action) => confirmChoice(ctx.app, { title: 'Delete comment pin', message, confirm: action }),
				notify: (message) => new Notice(`Oxidian: ${message}`)
			})
			// (Alt on the Comment tool's press puts the pin on the bare page, whatever is under it.)
			ctx.el.addEventListener('pointerdown', (e) => (bare = e.altKey), { capture: true })
			hosts.set(ctx, host)
			return { comments: host, overlay: host }
		},
		// (A getter: the pop-up offers *Comment* only while there is a hook, so none while comments are off.)
		get onComment() {
			return settings().enabled ? comment : undefined
		},
		exportComments: (ctx) => hosts.get(ctx)?.exported() ?? [],
		mount: (ctx) => {
			const host = hosts.get(ctx)
			if (!host) return
			const stops = [
				watch(
					() => ctx.pdf,
					() => host.pdfChanged()
				),
				watch(
					() => ctx.pagesPlaced,
					() => host.pagesPlaced()
				),
				plugin.settings.onChange(() => host.pagesPlaced()),
				takeShortcuts(ctx.session, (key, shift) => {
					if (typing(ctx.el.ownerDocument)) return false
					if (key === 'z' && !shift) return host.undo()
					return (key === 'z' && shift) || key === 'y' ? host.redo() : false
				})
			]
			// The comments UI comes up after the PDF views a reload reopens: looked for again once it has.
			const later = window.setTimeout(() => host.pdfChanged(), 0)
			return () => {
				window.clearTimeout(later)
				for (const stop of stops) stop()
			}
		}
	}
}

/** Adds comments to every PDF view. Call BEFORE `registerPdf` (see the file's notes). */
export function registerPdfComments(plugin: OxidianPlugin): void {
	plugin.register(registerPdfViewExtension(pdfCommentsExtension(plugin)))
}
