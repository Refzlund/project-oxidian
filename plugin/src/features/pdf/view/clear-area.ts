import type { CoverAnnotation } from '../core/types'
import { newId } from '@oxidian/drawing/model'
import { clearAreaToolId, coverAt, movePartToolId, placesUnder, redactToolId } from './area-marks'
import { addToCompanion, areaTool, isClosedFor } from './area-tool'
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

	→ KEY: over a part of a page moved elsewhere, the page the part is from is cleared there: the part shows it cleared
	  wherever it's moved (`core/pieces.ts` `blanksIn`), and a copy that redacts what's cleared removes its words.
	→ NOTE: pressing and holding is for a mouse or a pen: a finger's long press is the editor's menu.
*/

/** Tools a press with which may be held to see what a cleared area covers (they don't draw where pressed). */
export const holdsToReveal = (tool: string) => ['select', 'hand', clearAreaToolId, redactToolId, movePartToolId].includes(tool) || selectsText(tool)

/** *Clear area*: covers the dragged rectangle in the paper's colour, on each place of the PDF it's over. */
function clearAreaTool(ctx: PdfViewContext) {
	return areaTool(ctx, { id: clearAreaToolId, icon: 'lucide-square-dashed', label: 'Clear area', cursor: 'crosshair' }, 'cover', async (area, pdf, id) => {
		const places = await placesUnder(area, (page, rect) => pdf.layer.ownShown(page, rect))
		const papers = await Promise.all(
			places.map(({ page, rect }) =>
				pdf.layer.paperAround(page, rect).catch((error: unknown) => {
					// (A page that can't be drawn now still gets cleared, in white.)
					console.error('[Oxidian] PDFs: couldn’t sample the paper’s colour for a cleared area; it’s white', error)
					return '#ffffff'
				})
			)
		)
		if (isClosedFor(ctx, pdf, 'The PDF was closed before the last area was cleared, so that isn’t cleared. Open it and clear it again.')) return
		addToCompanion(ctx, (companion) => places.map(({ page, rect }, i): CoverAnnotation => ({ id: i ? newId() : id, type: 'cover', page, map: companion.header.pageMap, rect, paper: papers[i] })))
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
