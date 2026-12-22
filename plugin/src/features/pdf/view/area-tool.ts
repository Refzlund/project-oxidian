import { Notice } from 'obsidian'
import type { DrawingSession, HostTool } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { Annotation, Companion } from '../core/types'
import { newId } from '@oxidian/drawing/model'
import { areaOnPage, areaOnParts, type DraggedArea } from './area-marks'
import { areaDraft } from './peer-drafts'
import type { PdfViewContext } from './extensions'
import { boxBetween, minDrag } from './host-tools'
import { changeMarks } from './mark-history'
import type { OpenedPdf } from './opened-pdf.svelte'

/*
	──────────────────────────────
	   Dragging an area on a page
	──────────────────────────────
	What *Clear area* and *Redact* share: a tool that shows the rectangle being dragged (the view's marquee, and
	the others' while bound live: `peer-drafts.ts`), then hands over the area on the page the drag started on
	(`areaOnPage`) and on the moved parts it's over (`areaOnParts`); and adding what it makes to the companion note,
	saying so when the note can't take it.

	→ KEY: a press shorter than `minDrag` makes nothing, so the click can select the cleared area or mark under
	  it instead (`highlighter.ts`).
	→ NOTE: refused while the pages' sizes are still being read: an area placed on a stand-in size would land
	  somewhere else once the real one is known.
*/

/** How a tool looks in the toolbar (its pointer handlers are made here). */
export type AreaToolLook = Pick<HostTool, 'id' | 'icon' | 'label' | 'cursor' | 'key' | 'group'>

/**
 * A tool that drags areas on the pages. While bound live, the area being dragged is shown to the others as it
 * happens, on its page (`peer-drafts.ts`), and dropped with the id its annotation is made with.
 * @param kind - what it makes, as the others are shown it
 * @param made - an area was dragged on a page of the PDF open now, or on a part moved off one; `id` is the one to
 *   make its (first) annotation with
 */
export function areaTool(ctx: PdfViewContext, look: AreaToolLook, kind: 'cover' | 'redaction', made: (area: DraggedArea, pdf: OpenedPdf, id: string) => void): HostTool {
	let from: DisplayPoint | null = null
	/** The id the area dragged now will be made with (the others' preview goes once it's in their note). */
	let id = ''
	const marquee = (box: Parameters<OpenedPdf['layer']['setMarquee']>[0]) => ctx.pdf?.layer.setMarquee(box)
	/** The area between the press and `p`, as the others are shown it; null off the pages. */
	const inHand = (start: DisplayPoint, p: DisplayPoint) => {
		const pdf = ctx.pdf
		const area = pdf && !pdf.measuring ? areaOnPage(start, p, pdf.arrangement.slots, pdf.arrangement.matrices) : null
		return area ? areaDraft(kind, id, area) : null
	}
	return {
		...look,
		down: (p) => {
			from = p
			id = newId()
		},
		move: (p) => {
			if (!from) return
			marquee(boxBetween(from, p))
			ctx.session.hostDraft?.hold(inHand(from, p))
		},
		up: (p) => {
			const start = from
			from = null
			marquee(null)
			const pdf = ctx.pdf
			const given = () => ctx.session.hostDraft?.cancel()
			if (!start || !pdf) return given()
			const zoom = ctx.session.camera.zoom
			if (Math.abs(p.x - start.x) * zoom < minDrag && Math.abs(p.y - start.y) * zoom < minDrag) return given()
			if (pdf.measuring) {
				new Notice('This PDF’s page sizes are still being read. Try again in a moment.')
				return given()
			}
			const { slots, matrices } = pdf.arrangement
			const page = areaOnPage(start, p, slots, matrices)
			const parts = areaOnParts(start, p, slots, matrices, pdf.layer.pieces)
			if (!page && !parts.length) return given()
			made({ page, parts }, pdf, id)
			if (page) ctx.session.hostDraft?.drop(areaDraft(kind, id, page))
			else given()
		},
		cancel: () => {
			from = null
			marquee(null)
			ctx.session.hostDraft?.cancel()
		}
	}
}

/**
 * Whether the PDF something was being made in was closed meanwhile (another one in this view doesn't get it), which is
 * said until it's clicked away: whoever dragged over something takes it to be done.
 * @param lost - what to say
 */
export function isClosedFor(view: { readonly pdf: OpenedPdf | null }, pdf: OpenedPdf, lost: string): boolean {
	if (view.pdf === pdf) return false
	new Notice(lost, 0)
	return true
}

/**
 * Adds annotations to the companion note of the PDF the view shows, as one step of the editor's undo
 * (`mark-history.ts`); says so when it can't take them (it waits for its PDF).
 * @param view - the view: its open PDF now, and its editor, whose undo history takes the step
 * @param make - what to add, given the note as it is (its `pageMap` version, for `map`)
 * @returns whether they were added
 */
export function addToCompanion(view: { readonly pdf: OpenedPdf | null; session: Pick<DrawingSession, 'recordStep'> }, make: (companion: Companion) => Annotation[]): boolean {
	const say = () => new Notice(view.pdf?.store.reader ? 'You can only read the annotations of this PDF, so they can’t be changed here.' : 'These annotations wait for the new version of this PDF, and can’t be changed until it’s here.')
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
