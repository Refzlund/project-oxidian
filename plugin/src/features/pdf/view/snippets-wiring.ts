import { Notice, type App } from 'obsidian'
import type { DrawingElement } from '../../drawings/model'
import type { HostTool } from '../../drawings/session.svelte'
import type { PaletteView } from '../snippets/palette'
import { snippetTextContext, type SnippetsApi } from '../snippets/register'
import type { SignView } from '../snippets/sign'
import type { PdfViewContext, PdfViewExtension } from './extensions'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Snippets in the PDF view
	──────────────────────────────
	The snippets feature (`features/pdf/snippets`) in every PDF view, through the extension API: the *Snippets*
	tool, whose palette sits above the tools while it's in use (*Sign* first, the snippets, *New snippet*), and
	*Sign* (the palette's first entry, and the `sign-pdf` command for the active PDF).

	→ KEY: placed snippets and signatures join the drawing as ONE undoable step (`DrawingSession.insert`), on
	  the page under them (`DrawingHost.created`), selected, with the pointer tool picked so they can be moved
	  and resized at once.
*/

/** The *Snippets* tool: while it's in use the palette shows above the tools. */
export const snippetsTool: HostTool = { id: 'pdf-snippets', icon: 'lucide-stamp', label: 'Snippets and signatures' }

/** Adds placed elements as one undoable step, selected, and picks the pointer to move them. */
function placeIn(ctx: PdfViewContext, elements: DrawingElement[]): void {
	if (!elements.length) return
	if (!ctx.session.insert) {
		new Notice('The PDF isn’t ready for snippets yet.')
		return
	}
	ctx.session.insert(elements, { select: true })
	ctx.session.setTool?.('select')
}

/** A view's side of *Sign*: an area picked with *Zoom to area*, the signature placed in it, back to the zoom before. */
export function signView(ctx: PdfViewContext): SignView {
	return {
		pickArea: () => ctx.pickArea(),
		place: (elements) => placeIn(ctx, elements),
		back: () => void ctx.zoomBack(),
		say: (message) => new Notice(message)
	}
}

/** The world point in the middle of the view. */
function centreOf(ctx: PdfViewContext): { x: number; y: number } {
	const box = ctx.el.getBoundingClientRect()
	return ctx.worldAt(box.left + box.width / 2, box.top + box.height / 2) ?? { x: 0, y: 0 }
}

/** The views open now (their contexts), to find the active one for the *Sign* command. */
const live = new Set<PdfViewContext>()

/** The PDF view in the active pane, if it's one. */
function activeContext(app: App): PdfViewContext | null {
	const leaf = app.workspace.getMostRecentLeaf()
	for (const ctx of live) if (ctx.file && leaf?.view.containerEl.contains(ctx.el)) return ctx
	return null
}

/**
 * Snippets in every PDF view (see the file's notes), and the *Sign* command.
 * @param api - what `registerSnippets` returned
 */
export function snippetsExtension(app: App, api: SnippetsApi): PdfViewExtension {
	const textOf = (ctx: PdfViewContext) => snippetTextContext(app, ctx.file?.path ?? '')
	const sign = (ctx: PdfViewContext) =>
		api.sign(signView(ctx), textOf(ctx)).catch((error: unknown) => {
			console.error('[Oxidian] PDFs: signing failed', error)
			new Notice(`Signing failed: ${error instanceof Error ? error.message : String(error)}`)
		})
	api.addSignCommand(() => {
		const ctx = activeContext(app)
		return ctx ? { view: signView(ctx), text: textOf(ctx) } : null
	})
	return {
		id: 'pdf-snippets',
		hostTools: () => [snippetsTool],
		mount: (ctx) => {
			live.add(ctx)
			const palette: PaletteView = {
				worldAt: (x, y) => ctx.worldAt(x, y),
				centre: () => centreOf(ctx),
				place: (elements) => placeIn(ctx, elements),
				text: () => textOf(ctx),
				sign: () => void sign(ctx)
			}
			let remove: (() => void) | null = null
			const stop = watch(
				() => ctx.session.activeTool,
				(tool) => {
					if (tool === snippetsTool.id && !remove) {
						// (In the editor itself: the palette's place is set from the editor's own insets.)
						const editor = ctx.el.querySelector<HTMLElement>('.oxidian-drawing-editor')
						if (editor) remove = api.mountPalette(editor, palette)
					} else if (tool !== snippetsTool.id && remove) {
						remove()
						remove = null
					}
				}
			)
			return () => {
				live.delete(ctx)
				stop()
				remove?.()
			}
		}
	}
}
