import { Notice, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { confirmChoice } from '../../../shared/confirm-choice'
import { registerPdfViewExtension, type PdfViewContext, type PdfViewExtension } from '../../pdf/view/extensions'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import { selectsText } from '../../pdf/view/host-tools'
import type { PagePointerHandler } from '../../pdf/view/page-pointer'
import { watch } from '../../pdf/view/watch.svelte'
import { PdfCommentHost } from './pdf-host'
import { openCommentsPanel } from '../components/open-panel'

/*
	──────────────────────────────
	   Comments in the PDF view, wired
	──────────────────────────────
	The PDF view's comments host (`pdf-host.ts`), added through the PDF view's extension API: the editor's own
	*Comment* tool and Shift+C (`editorComments`), the selection pop-up's *Comment* (`onComment`, offered while
	the Comments setting is on), threads in *Save a copy* (`exportComments`), a link's `#id=` opening its pin's
	card (`onTarget`), and what follows the view in `mount`: the PDF shown, the pages' places, the settings and
	renames. Undo needs nothing here: the editor's history asks the host first (`DrawingHistory`), for Ctrl/Cmd+Z
	and the toolbar's buttons alike.

	→ KEY: registered BEFORE `registerPdf` (`start.ts`), as every view extension must be; the comments UI
	  (`plugin.comments`) is set up after it, so the host asks for it when it needs it, and the mount looks again
	  once the plugin's start has run on.
*/

/**
 * @description Hovers and clicks on commented text, with the tools that select or select text: the comment's
 *   card opens (`PdfCommentHost.clickComment`).
 */
export function commentClicks(ctx: Pick<PdfViewContext, 'session'>, host: Pick<PdfCommentHost, 'commentAt' | 'clickComment'>): PagePointerHandler {
	const selecting = () => {
		const tool = ctx.session.activeTool
		return tool === 'select' || tool === 'hand' || selectsText(tool)
	}
	return {
		hover: (_e, world) => selecting() && host.commentAt(world) !== null,
		click: (_e, world) => selecting() && host.clickComment(world)
	}
}

/** Whether a vault rename moves the comments' note (or the PDF it follows): their paths, before and after. */
export const renames = (notePath: string, pdfPath: string | null, path: string, oldPath: string): boolean =>
	oldPath === notePath || path === notePath || (pdfPath !== null && (path === pdfPath || oldPath === pdfPath))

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
				typing: () => typing(ctx.el.ownerDocument),
				confirm: (message, action) => confirmChoice(ctx.app, { title: 'Delete comment pin', message, confirm: action }),
				notify: (message) => new Notice(`Oxidian: ${message}`),
				openPanel: () => openCommentsPanel(plugin.app, plugin.manifest.id)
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
		onTarget: (target, ctx) => {
			if (target.id) hosts.get(ctx)?.openTarget(target.id)
		},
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
				// A click on commented text opens its card (the highlighter leaves a comment's highlight alone).
				ctx.onPagePointer(commentClicks(ctx, host)),
				// (A renamed note is attached again under its new path at once, not at the next camera move.)
				(() => {
					// (Only the note's own rename, or its PDF's: a folder renamed sends one event per file.)
					const ref = ctx.app.vault.on('rename', (file, oldPath) => {
						if (renames(host.path, ctx.pdf?.file.path ?? null, file.path, oldPath)) host.pdfChanged()
					})
					return () => ctx.app.vault.offref(ref)
				})()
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
