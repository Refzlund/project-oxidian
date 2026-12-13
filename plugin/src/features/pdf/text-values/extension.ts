import { debounce } from 'obsidian'
import { onValuesArrived } from '../../../shared/values-arrived'
import { valuesFor } from '../../drawings/text'
import type { VariablesService } from '../../variables/service'
import type { PdfViewContext, PdfViewExtension } from '../view/extensions'
import { watch } from '../view/watch.svelte'
import { textBoxesNote } from './note'

/**
 * `{{variables}}` and `... =` answers in a PDF's text boxes (`note.ts`): works the values out as the drawing
 * view does (`session.values`, `valuesVersion`), again when the texts change, when any note's metadata changes
 * (the companion's properties, another note's values), when values arrive in the background, and when the
 * settings change. The view's `renderText` draws them (`renderDrawingText`, with the companion note as source).
 * @param service - the Variables feature's, shared by every view showing values
 */
export function textValuesExtension(service: VariablesService): PdfViewExtension {
	return { id: 'text-values', mount: (ctx) => followValues(ctx, service) }
}

/** Keeps one view's `session.values` current. Returns its cleanup. */
function followValues(ctx: PdfViewContext, service: VariablesService): () => void {
	const { app, session } = ctx
	/** Counts computations, so a slow companion read that's been overtaken drops its result. */
	let runs = 0
	/** The note last worked out, so a change to no text (a stroke drawn) works nothing out again. */
	let lastNote: string | null = null

	const compute = async (force: boolean) => {
		const run = ++runs
		const pdf = ctx.pdf
		const path = pdf?.store.path ?? null
		const companion = path ? app.vault.getFileByPath(path) : null
		const companionText = companion ? await app.vault.cachedRead(companion) : null
		if (run !== runs) return
		const note = path ? textBoxesNote(companionText, session.drawing) : null
		if (!force && (note?.text ?? null) === lastNote) return
		lastNote = note?.text ?? null
		const hadValues = session.values !== null
		session.values = note && path ? valuesFor(ctx.plugin, service, note.text, path, note.blockFrom) : null
		if (hadValues || session.values) session.valuesVersion++
	}
	const run = (force: boolean) =>
		void compute(force).catch((error: unknown) => console.error('[Oxidian] PDFs: the values in text boxes could not be worked out', error))
	const changed = debounce(() => run(false), 300, true)
	const elsewhere = debounce(() => run(true), 300, true)

	const unwatchPdf = watch(() => ctx.pdf, () => run(true))
	// At once while no values show (the PDF's texts just arrived: no `{{author}}` showing as written meanwhile);
	// a while after the last change once they do, as the drawing view does.
	const unwatchDrawing = watch(() => session.drawing, () => (session.values ? changed() : run(false)))
	const metadata = app.metadataCache.on('changed', () => elsewhere())
	// (A spreadsheet read in the background, a maths answer: no metadata changes for those.)
	const arrived = onValuesArrived(app, () => elsewhere())
	const offSettings = ctx.plugin.settings.onChange(() => elsewhere())
	return () => {
		runs++
		changed.cancel()
		elsewhere.cancel()
		unwatchPdf()
		unwatchDrawing()
		app.metadataCache.offref(metadata)
		app.workspace.offref(arrived)
		offSettings()
	}
}
