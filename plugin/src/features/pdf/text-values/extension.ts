import type { ParsedDrawing } from '@oxidian/drawing/format'
import type { BoxElement } from '@oxidian/drawing/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { VariablesService } from '../../variables/service'
import type { ShownText } from '../save/save-context'
import { arrange } from '../view/canvas-elements'
import type { PdfViewContext, PdfViewExtension } from '../view/extensions'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { watch } from '../view/watch.svelte'
import { followTexts } from './follow'
import { textsOnCanvas } from './note'
import { shownWith, valuesThere } from './shown'

/**
 * `{{variables}}` and `... =` answers in a PDF's text boxes (`note.ts`): keeps the values as `follow.ts` works them out
 * (`session.values`, `valuesVersion`), at once when the texts change (as a drawing does them on each change). The view's
 * `renderText` draws them (`renderDrawingText`, with the companion note as source).
 * @param service - the Variables feature's, shared by every view showing values
 */
export function textValuesExtension(service: VariablesService): PdfViewExtension {
	return { id: 'text-values', mount: (ctx) => followValues(ctx, service) }
}

/** The service each view's values come from (`followValues`), by its editor's session. */
const services = new WeakMap<DrawingSession, VariablesService>()

/**
 * A view's text boxes and shape labels as it shows them now, as plain text: what a copy or a print of its PDF writes.
 * @returns each element's text and what to say of it, from the values shown at the call; undefined for a view whose values aren't followed
 */
export function shownTexts(ctx: PdfViewContext): ((element: BoxElement) => ShownText) | undefined {
	const { plugin, session } = ctx
	const service = services.get(session)
	if (!service) return undefined
	return shownWith(plugin, service, ctx.pdf?.store.path ?? '', session.values)
}

/**
 * Waits until the values of all of a view's text boxes and shape labels are there, a few seconds at most (`valuesThere`):
 * a text scrolled out of sight was never drawn, so its `{{…}}` are first asked for here.
 */
export async function textsReady(ctx: PdfViewContext): Promise<void> {
	const { plugin, session } = ctx
	if (!services.has(session)) return
	await valuesThere(plugin, () => ctx.pdf && { texts: textBoxes(ctx.pdf).elements, values: session.values })
}

/**
 * The PDF's text boxes as the editor holds them now, in world positions (their reading order is the pages').
 *
 * → GOTCHA: not `session.drawing`. The host gives the editor that drawing only when the ink changed
 *   ELSEWHERE (`editor-bridge.ts`); the editor's own changes go to the companion's store and leave it as it
 *   was, so a box typed in this view was never in it, and its answer showed only while it was being typed.
 */
function textBoxes(pdf: OpenedPdf): ParsedDrawing {
	const { annotations } = pdf.store.companion
	// (An embed edited in place shows some pages only; its texts read the values given on the others too, in the pages' order.)
	const hides = pdf.arrangement.slots.some((slot) => slot.hidden)
	const arrangement = hides ? arrange(pdf.geometries, pdf.turns ?? 0, { mode: 'column' }, annotations, pdf.arrangement.matrices) : pdf.arrangement
	return textsOnCanvas(annotations, arrangement)
}

/** Keeps one view's `session.values` current. Returns its cleanup. */
function followValues(ctx: PdfViewContext, service: VariablesService): () => void {
	const { session } = ctx
	services.set(session, service)
	const followed = () => {
		const { pdf } = ctx
		return pdf && { pdf, path: pdf.store.path, texts: () => textBoxes(pdf) }
	}
	const following = followTexts(ctx.plugin, service, followed, (values) => {
		const hadValues = session.values !== null
		session.values = values
		if (hadValues || values) session.valuesVersion++
	})
	const unwatchPdf = watch(() => ctx.pdf, () => following.pdfChanged())
	// Every change to the annotations, this view's own and those made elsewhere: at once, so a box left shows its
	// answer as it did while typed, with no moment without it.
	const unwatchTexts = watch(() => ctx.pdf?.store.companion, () => following.textsChanged())
	return () => {
		following.stop()
		unwatchPdf()
		unwatchTexts()
	}
}
