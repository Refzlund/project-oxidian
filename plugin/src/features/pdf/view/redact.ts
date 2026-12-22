import { newId } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import type { RedactionAnnotation } from '../core/types'
import type { PageText } from '../render/page-text'
import { placesUnder, rectsToRedact, redactionLook, redactionsFromSelection, redactToolId } from './area-marks'
import { addToCompanion, areaTool, pickTool } from './area-tool'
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
		const places = await placesUnder(area, (page, rect) => pdf.layer.isBlank(page, rect))
		const rects = await Promise.all(places.map((place) => rectsToRedact(place, (page) => ownTextOf(pdf, page))))
		// (A PDF opened in this pane meanwhile doesn't get marks made on the last one.)
		if (ctx.pdf !== pdf) return
		const look = redactionLook(ctx.plugin.settings.data.pdf)
		addToCompanion(ctx, (companion) => places.map(({ page }, i): RedactionAnnotation => ({ id: i ? newId() : id, type: 'redaction', page, map: companion.header.pageMap, rects: rects[i], ...look })))
	})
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
		// (A PDF opened in this pane meanwhile doesn't get marks made from the last one's words.)
		return withCover(selection, pdf.texts).then((covered) => {
			if (ctx.pdf === pdf) mark(covered)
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
