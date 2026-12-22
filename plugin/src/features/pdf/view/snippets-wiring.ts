import { Notice, type App } from 'obsidian'
import type { DrawingElement } from '../../drawings/model'
import type { HostTool } from '../../drawings/session.svelte'
import type { Snippet } from '../snippets/model'
import type { PaletteView } from '../snippets/palette'
import { snippetTextContext, type SnippetsApi } from '../snippets/register'
import type { SignView } from '../snippets/sign'
import { activePdfView, type PdfViewContext, type PdfViewExtension } from './extensions'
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
		pickArea: async () => {
			const hint = new Notice('Drag over the place to sign, or click it.', 0)
			try {
				return await ctx.pickArea()
			} finally {
				hint.hide()
			}
		},
		pageOf: (area) => {
			// (By its middle: a drag may start or end beside the page.)
			const middle = { x: area.x + area.w / 2, y: area.y + area.h / 2 }
			const slot = ctx.pdf?.arrangement.slots.find(({ page, hidden }) => !hidden && middle.x >= page.x && middle.x <= page.x + page.w && middle.y >= page.y && middle.y <= page.y + page.h)
			return slot?.page ?? null
		},
		place: (elements) => placeIn(ctx, elements),
		back: () => void ctx.zoomBack()
	}
}

/** The world point in the middle of the view. */
function centreOf(ctx: PdfViewContext): { x: number; y: number } {
	const box = ctx.el.getBoundingClientRect()
	return ctx.worldAt(box.left + box.width / 2, box.top + box.height / 2) ?? { x: 0, y: 0 }
}

/**
 * Snippets in every PDF view (see the file's notes), and the *Sign* command.
 * @param api - what `registerSnippets` returned
 */
export function snippetsExtension(app: App, api: SnippetsApi): PdfViewExtension {
	const textOf = (ctx: PdfViewContext) => snippetTextContext(app, ctx.file?.path ?? '')
	const sign = (ctx: PdfViewContext, using?: Snippet) =>
		api.sign(signView(ctx), textOf(ctx), using).catch((error: unknown) => {
			console.error('[Oxidian] PDFs: signing failed', error)
			new Notice(`Signing failed: ${error instanceof Error ? error.message : String(error)}`)
		})
	api.addSignCommand(() => {
		const ctx = activePdfView(app)
		return ctx ? () => void sign(ctx) : null
	})
	return {
		id: 'pdf-snippets',
		hostTools: () => [snippetsTool],
		mount: (ctx) => {
			const palette: PaletteView = {
				worldAt: (x, y) => ctx.worldAt(x, y),
				centre: () => centreOf(ctx),
				place: (elements) => placeIn(ctx, elements),
				text: () => textOf(ctx),
				sign: (using) => void sign(ctx, using)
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
				stop()
				remove?.()
			}
		}
	}
}
