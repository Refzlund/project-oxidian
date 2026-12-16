import { newId } from '@oxidian/drawing/model'
import type { CoverAnnotation } from '../core/types'
import { clearAreaToolId, coverAt, redactToolId } from './area-marks'
import { addToCompanion, areaTool } from './area-tool'
import type { PdfViewContext, PdfViewExtension } from './extensions'
import { selectsText } from './host-tools'

/*
	──────────────────────────────
	        Clear an area
	──────────────────────────────
	Design → Clear an area: drag a rectangle with *Clear area* and it fills with the paper's own colour,
	sampled from the page just around it (`PageLayer.paperAround`), so a cream scan gets cream; the page's look
	(Theme mode) recolours it as it does the page. It's a `cover` in the companion note: the PDF is untouched.
	*Show originals* (top right) and holding U outline every cleared area with the original showing faintly
	(`pdf-view.ts`, the page layer); pressing and holding one shows its original fully until let go. Clicking
	one selects it, and deleting it brings the original back (`highlighter.ts`).

	→ NOTE: pressing and holding is for a mouse or a pen: a finger's long press is the editor's menu.
*/

/** Tools a press with which may be held to see what a cleared area covers (they don't draw where pressed). */
const holdsToReveal = (tool: string) => ['select', 'hand', clearAreaToolId, redactToolId].includes(tool) || selectsText(tool)

/** *Clear area*: covers the dragged rectangle in the paper's colour. */
function clearAreaTool(ctx: PdfViewContext) {
	return areaTool(ctx, { id: clearAreaToolId, icon: 'lucide-square-dashed', label: 'Clear area', cursor: 'crosshair' }, async (area, pdf) => {
		const paper = await pdf.layer.paperAround(area.page, area.rect).catch((error: unknown) => {
			// (A page that can't be drawn now still gets cleared, in white.)
			console.error('[Oxidian] PDFs: couldn’t sample the paper’s colour for a cleared area; it’s white', error)
			return '#ffffff'
		})
		if (ctx.pdf !== pdf) return
		addToCompanion(pdf, ctx.session, (companion): CoverAnnotation[] => [{ id: newId(), type: 'cover', page: area.page, map: companion.header.pageMap, rect: area.rect, paper }])
	})
}

/** Pressing and holding a cleared area shows what it covers until let go. */
function mountReveal(ctx: PdfViewContext): () => void {
	return ctx.onPagePointer({
		hold: (_e, world) => {
			const pdf = ctx.pdf
			const at = ctx.pageAt(world)
			if (!pdf || !at || !holdsToReveal(ctx.session.activeTool)) return null
			const cover = coverAt(pdf.store.companion.annotations, at.page, at.point)
			if (!cover) return null
			pdf.layer.revealCover(cover.id)
			return () => pdf.layer.revealCover(null)
		}
	})
}

/** *Clear area* in every PDF view (see the file's notes). */
export const clearAreaExtension: PdfViewExtension = { id: 'pdf-clear-area', hostTools: (ctx) => [clearAreaTool(ctx)], mount: mountReveal }
