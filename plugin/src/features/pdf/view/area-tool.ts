import { Notice } from 'obsidian'
import type { DrawingSession, HostTool } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { Annotation, Companion } from '../core/types'
import { areaOnPage, type PageArea } from './area-marks'
import type { PdfViewContext } from './extensions'
import { boxBetween, minDrag } from './host-tools'
import { changeMarks } from './mark-history'
import type { OpenedPdf } from './opened-pdf.svelte'

/*
	──────────────────────────────
	   Dragging an area on a page
	──────────────────────────────
	What *Clear area* and *Redact* share: a tool that shows the rectangle being dragged (the view's marquee),
	then hands over the area on the page the drag started on (`areaOnPage`); and adding what it makes to the
	companion note, saying so when the note can't take it.

	→ KEY: a press shorter than `minDrag` makes nothing, so the click can select the cleared area or mark under
	  it instead (`highlighter.ts`).
	→ NOTE: refused while the pages' sizes are still being read: an area placed on a stand-in size would land
	  somewhere else once the real one is known.
*/

/** How a tool looks in the toolbar (its pointer handlers are made here). */
export type AreaToolLook = Pick<HostTool, 'id' | 'icon' | 'label' | 'cursor' | 'key' | 'group'>

/**
 * A tool that drags areas on the pages.
 * @param made - an area was dragged on a page of the PDF open now
 */
export function areaTool(ctx: PdfViewContext, look: AreaToolLook, made: (area: PageArea, pdf: OpenedPdf) => void): HostTool {
	let from: DisplayPoint | null = null
	const marquee = (box: Parameters<OpenedPdf['layer']['setMarquee']>[0]) => ctx.pdf?.layer.setMarquee(box)
	return {
		...look,
		down: (p) => {
			from = p
		},
		move: (p) => {
			if (from) marquee(boxBetween(from, p))
		},
		up: (p) => {
			const start = from
			from = null
			marquee(null)
			const pdf = ctx.pdf
			if (!start || !pdf) return
			const zoom = ctx.session.camera.zoom
			if (Math.abs(p.x - start.x) * zoom < minDrag && Math.abs(p.y - start.y) * zoom < minDrag) return
			if (pdf.measuring) {
				new Notice('This PDF’s page sizes are still being read. Try again in a moment.')
				return
			}
			const area = areaOnPage(start, p, pdf.arrangement.slots, pdf.arrangement.matrices)
			if (area) made(area, pdf)
		},
		cancel: () => {
			from = null
			marquee(null)
		}
	}
}

/**
 * Adds annotations to the companion note of the PDF the view shows, as one step of the editor's undo
 * (`mark-history.ts`); says so when it can't take them (it waits for its PDF).
 * @param view - the view: its open PDF now, and its editor, whose undo history takes the step
 * @param make - what to add, given the note as it is (its `pageMap` version, for `map`)
 * @returns whether they were added
 */
export function addToCompanion(view: { readonly pdf: OpenedPdf | null; session: Pick<DrawingSession, 'recordStep'> }, make: (companion: Companion) => Annotation[]): boolean {
	const say = () => new Notice('These annotations wait for the new version of this PDF, and can’t be changed until it’s here.')
	const accepted = changeMarks(
		() => view.pdf?.store,
		view.session,
		(companion) => {
			const added = make(companion)
			return added.length ? { ...companion, annotations: [...companion.annotations, ...added] } : companion
		},
		say
	)
	if (!accepted) say()
	return accepted
}

/**
 * Picks a tool in a view, once its editor is there to pick it (a command run right after the PDF opened).
 * Gives up after two seconds.
 */
export function pickTool(ctx: PdfViewContext, id: string, tries = 40): void {
	if (ctx.session.setTool) {
		ctx.session.setTool(id)
		return
	}
	if (tries > 0) window.setTimeout(() => pickTool(ctx, id, tries - 1), 50)
}
