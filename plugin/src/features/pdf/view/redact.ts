import { newId } from '@oxidian/drawing/model'
import { Notice } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { PageSeen } from '../core/beside-parts'
import { longestBar } from '../core/drawn-shapes'
import type { RedactionAnnotation, UserRect } from '../core/types'
import type { PageText } from '../render/page-text'
import { placesUnder, rectsToRedact, redactionLook, redactionsFromSelection, redactToolId, seenIn, type PartArea } from './area-marks'
import { addToCompanion, areaTool, isClosedFor, pickTool } from './area-tool'
import { activePdfView, registerPdfViewExtension, type PdfSelectionItem, type PdfViewContext, type PdfViewExtension } from './extensions'
import type { OpenedPdf } from './opened-pdf.svelte'
import { withCover, type PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Marking for redaction
	──────────────────────────────
	Design → Redact, in the view: the *Redact* tool marks a dragged area, the selection pop-up's *Redact* marks
	selected text (its words kept for the redacted copy's leak check), and *Redact every match* (the *PDF
	tools* menu) marks every hit of a search. Marks are hatched red outlines over the page, which stays
	readable: only *Save a redacted copy* removes what's under them (`features/pdf/save`, `write/redact.ts`).
	Clicking a mark selects it; deleting it unmarks the area (`highlighter.ts`). New marks get the box colour and
	label of Settings → PDFs → Redaction (`redactionLook`), which the redacted copy draws.

	→ KEY: what's marked on a part of a page moved elsewhere is marked where the PDF has it, all three ways: it's
	  shown on the part wherever that is moved next, and stays marked when the part is deleted (`core/pieces.ts`).
	→ NOTE: the tools page's *Redact* opens the PDF here and runs the `redact-pdf` command, which picks the tool
	  (`tools-wiring.ts`).
*/

/** What the tool and the pop-up item are called. */
const redactLabel = 'Redact (mark for a redacted copy)'

/** The icon the PDF tools give *Redact* (`tools/catalog.ts`). */
const redactIcon = 'lucide-square-slash'

/** *Redact*: marks the dragged rectangle, on each place of the PDF it's over. */
function redactTool(ctx: PdfViewContext) {
	return areaTool(ctx, { id: redactToolId, icon: redactIcon, label: redactLabel, cursor: 'crosshair' }, 'redaction', async (area, pdf, id) => {
		const places = await placesUnder(area, (page, rect) => pdf.layer.ownShown(page, rect))
		const marked = await Promise.all(places.map((place) => rectsToRedact(place, (part) => seenAround(pdf, part))))
		if (isClosed(ctx, pdf)) return
		const look = redactionLook(ctx.plugin.settings.data.pdf)
		// (What's outside a gap on the page is one mark, the largest of it first: that one gets the label.)
		const own = places.filter((place) => !('piece' in place)).map(({ rect }) => rect)
		const marks = places.map(({ page }, i) => ({ page, rects: marked[i].rects })).slice(own.length)
		if (own.length) marks.unshift({ page: places[0].page, rects: own.sort((a, b) => sizeOf(b) - sizeOf(a)) })
		addToCompanion(ctx, (companion) => marks.map(({ page, rects }, i): RedactionAnnotation => ({ id: i ? newId() : id, type: 'redaction', page, map: companion.header.pageMap, rects, ...look })))
		for (const page of new Set(places.map(({ page }) => page))) {
			const looks = marked.filter((_, i) => places[i].page === page).map(({ look }) => look)
			const from = `Look at page ${page}, where the part you marked was moved from: `
			if (looks.includes('not drawn')) new Notice(`${from}it couldn’t be drawn just now, to check whether the part was cut through what you marked. If any of that can still be read beside its old place, mark that too.`, 0)
			else if (looks.includes('cut')) new Notice(`${from}it was cut through something there. If any of what you marked can still be read beside its old place, mark that too.`, 0)
			// (Seeing nothing cut can be wrong too, and once the part is deleted the copy can't tell it was there.)
			else if (places.some((place) => place.page === page && 'piece' in place)) new Notice(`${from}check that none of what you marked can still be read there.`)
		}
	})
}

/** How large a rectangle is. */
const sizeOf = ([left, bottom, right, top]: UserRect) => (right - left) * (top - bottom)

/** Whether the PDF something was being marked in was closed meanwhile, which is said. */
const isClosed = (ctx: PdfViewContext, pdf: OpenedPdf) => isClosedFor(ctx, pdf, 'The PDF was closed before the last mark for redaction was made, so that isn’t marked. Open it and mark it again.')

/** What's seen of the page a moved part is from, around an area of it (`rectsToRedact`). */
async function seenAround(pdf: OpenedPdf, { page, rect }: PartArea): Promise<PageSeen> {
	const text = await ownTextOf(pdf, page)
	try {
		const { layer } = pdf
		// (One after the other: what PDF.js reads of a page for one may be let go again by the next.)
		const shapes = await layer.drawnOn(page)
		// (As far around it as tells a ruled line or a shaded row from a letter's stroke: a copy has all of the page.)
		const drawn = await layer.drawnAround(page, rect, longestBar)
		return seenIn(text, drawn, shapes)
	} catch (error) {
		// (Recovered: the person is told to look at the page themselves.)
		console.error(`[Oxidian] PDFs: page ${page} couldn't be drawn to see what a part moved from it was cut through`, error)
		return seenIn(text, null, { letters: [], plain: [] })
	}
}

/** A page's own text, its characters placed; null when it can't be read (reported). */
async function ownTextOf(pdf: OpenedPdf, page: number): Promise<PageText | null> {
	try {
		return (await pdf.source.texts()?.placed(page)) ?? null
	} catch (error) {
		console.error(`[Oxidian] PDFs: page ${page}'s text couldn't be read; only the area dragged is marked for redaction`, error)
		return null
	}
}

/** The pop-up's *Redact*: marks the selected text (or the highlight clicked), on each page it runs over. */
const redactSelection: PdfSelectionItem = {
	id: 'redact',
	label: redactLabel,
	icon: redactIcon,
	order: 60,
	when: (selection) => selection.parts.some((part) => part.quads.length > 0),
	run: (selection, ctx) => {
		const mark = (covered: PdfTextSelection) => {
			addToCompanion(ctx, (companion) => redactionsFromSelection(covered, companion.header.pageMap, newId, redactionLook(ctx.plugin.settings.data.pdf)))
		}
		// A highlight clicked has only its marks' lines: its whole type is read from its page first. Selected text
		// has it already, and is marked at once.
		const pdf = ctx.pdf
		if (!pdf?.texts || selection.parts.every((part) => part.cover)) return mark(selection)
		return withCover(selection, pdf.texts).then((covered) => {
			if (!isClosed(ctx, pdf)) mark(covered)
		})
	}
}

/** *Redact* in every PDF view: the tool and the pop-up's item (see the file's notes). */
export const redactExtension: PdfViewExtension = { id: 'pdf-redact', hostTools: (ctx) => [redactTool(ctx)], selectionItems: [redactSelection] }

/**
 * Registers *Redact* in the PDF view (register it before the view type: `extensions.ts`), and the
 * `redact-pdf` command, which picks the tool in the PDF view in front.
 */
export function registerRedact(plugin: OxidianPlugin): void {
	plugin.register(registerPdfViewExtension(redactExtension))
	plugin.addCommand({
		id: 'redact-pdf',
		name: 'Redact: mark areas of the PDF for a redacted copy',
		checkCallback: (checking) => {
			const ctx = activePdfView(plugin.app)
			if (!ctx) return false
			if (!checking) pickTool(ctx, redactToolId)
			return true
		}
	})
}
