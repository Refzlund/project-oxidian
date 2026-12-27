import { debounce } from 'obsidian'
import type { ParsedDrawing } from '@oxidian/drawing/format'
import type { BoxElement, DrawingElement } from '@oxidian/drawing/model'
import { onValuesArrived } from '../../../shared/values-arrived'
import type { DrawingSession } from '../../drawings/session.svelte'
import { drawingTextResults, plainDrawingText, valuesFor } from '../../drawings/text'
import type { DrawingValues } from '../../drawings/values'
import { isArriving, pendingJob, type Result } from '../../variables/expression'
import { readsOtherNote, targetReadsOtherNote } from '../../variables/other-notes'
import { scan } from '../../variables/scan'
import type { VariablesService } from '../../variables/service'
import type { ShownText } from '../save/save-context'
import type { PdfViewContext, PdfViewExtension } from '../view/extensions'
import { inkOnCanvas } from '../view/canvas-elements'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { watch } from '../view/watch.svelte'
import { plainText } from '../write/drawing-items'
import { textBoxesKey, textBoxesNote } from './note'

/**
 * `{{variables}}` and `... =` answers in a PDF's text boxes (`note.ts`): works the values out as the drawing
 * view does (`session.values`, `valuesVersion`), at once when the texts change (as a drawing does them on each
 * change), and again when another note's metadata changes (its values), when the companion's own text changes
 * what Variables reads (its properties, its words), when values arrive in the background, and when the
 * settings change. Nothing is worked out for a change Variables doesn't read (`textBoxesKey`). The view's `renderText` draws them
 * (`renderDrawingText`, with the companion note as source).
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
	const { values } = session
	const path = ctx.pdf?.store.path ?? ''
	const fromOthers = otherNotesIn(service, path, values)
	return ({ id, text = '' }) => {
		const results = drawingTextResults(plugin, text, id, values)
		const shown = plainDrawingText(plugin, service, text, id, path, values, plainText)
		return {
			text: shown,
			ready: !!results && !results.some((result) => isArriving(result) || pendingJob(result)),
			fromOtherNotes: !!results?.some((result) => 'value' in result) && fromOthers(text)
		}
	}
}

/**
 * Tells whether what a text shows comes from another note: it reads one itself, or it reads a `$variable` where
 * something of this PDF (another text box, its companion note) was given its value by one.
 */
function otherNotesIn(service: VariablesService, path: string, values: DrawingValues | null): (text: string) => boolean {
	const { isThisNote } = service.contextFor(path)
	const assigned = !!values?.evaluation.assignments.some(({ expression }) => readsOtherNote(expression, isThisNote))
	return (text) => {
		if (assigned && text.includes('$')) return true
		const { references, queries } = scan(text)
		return references.some(({ target }) => targetReadsOtherNote(target, isThisNote)) || queries.some(({ expression }) => readsOtherNote(expression, isThisNote))
	}
}

/** How long a copy waits for values that aren't ready, and how often it looks. */
const longestWait = 4000
const lookEvery = 100

/**
 * Waits until the values of all of a view's text boxes and shape labels are there, a few seconds at most: a text scrolled
 * out of sight was never drawn, so its `{{…}}` are first asked for here. Answers that gave up aren't waited for.
 */
export async function textsReady(ctx: PdfViewContext): Promise<void> {
	const { plugin, session } = ctx
	if (!services.has(session)) return
	const arriving = ({ id, text }: DrawingElement & { text?: string }) => {
		const results = drawingTextResults(plugin, text ?? '', id, session.values)
		return !results || results.some(isArriving)
	}
	for (const until = performance.now() + longestWait; performance.now() < until; ) {
		// (Every one is asked, so that all that's missing is fetched at once.)
		if (!ctx.pdf || !textBoxes(ctx.pdf).elements.filter(arriving).length) return
		await new Promise((resolve) => window.setTimeout(resolve, lookEvery))
	}
}

/**
 * Values whose `{{…}}` are each worked out once, by whoever asks first: a `{{=RAND()}}` or `{{=NOW()}}` is worked out when
 * it's drawn, from numbers and a clock any note's change draws afresh, so a print asking later would say another value
 * than the box still shows. Errors are asked again: a value may have arrived since.
 */
function workedOutOnce(values: DrawingValues): DrawingValues {
	const { evaluation } = values
	const known = new Map<string, Result>()
	const resolve: typeof evaluation.resolve = (target, position) => {
		const key = `${position} ${JSON.stringify(target)}`
		const result = known.get(key) ?? evaluation.resolve(target, position)
		if ('value' in result) known.set(key, result)
		return result
	}
	return { ...values, evaluation: { ...evaluation, resolve } }
}

/**
 * The PDF's text boxes as the editor holds them now, in world positions (their reading order is the pages').
 *
 * → GOTCHA: not `session.drawing`. The host gives the editor that drawing only when the ink changed
 *   ELSEWHERE (`editor-bridge.ts`); the editor's own changes go to the companion's store and leave it as it
 *   was, so a box typed in this view was never in it, and its answer showed only while it was being typed.
 */
function textBoxes(pdf: OpenedPdf): ParsedDrawing {
	// (Only what holds text: a stroke's points aren't worth placing on every change.)
	const texts = pdf.store.companion.annotations.filter((a) => typeof (a as { text?: unknown }).text === 'string')
	return { version: 1, elements: inkOnCanvas(texts, pdf.arrangement).elements }
}

/** Keeps one view's `session.values` current. Returns its cleanup. */
function followValues(ctx: PdfViewContext, service: VariablesService): () => void {
	const { app, session } = ctx
	services.set(session, service)
	/** Counts reads of the companion, so a slow one that's been overtaken drops its result. */
	let runs = 0
	/**
	 * What Variables read for the values shown (`textBoxesKey`), so a change it doesn't read (a stroke drawn, a box
	 * sized to its text, moved or coloured) works nothing out again and leaves every box as drawn.
	 */
	let lastKey: string | null = null
	/**
	 * The companion note's text as last read (null: the PDF has none yet), and the PDF it was read for. The texts'
	 * changes are worked out against it at once; it's read again whenever a note's metadata changes, which its
	 * own properties and words changing (and its saves) do.
	 */
	let read: { pdf: OpenedPdf; text: string | null } | null = null

	/** Works the values out from the texts now and the companion as last read. `force`: even when the note is the same. */
	const work = (force: boolean) => {
		const pdf = ctx.pdf
		// (Before the companion is read for this PDF, nothing: `reread` works them out once it is.)
		if (pdf && read?.pdf !== pdf) return
		const path = pdf?.store.path ?? null
		const drawing = pdf && path ? textBoxes(pdf) : null
		const key = drawing ? textBoxesKey(read!.text, drawing) : null
		if (!force && key === lastKey) return
		lastKey = key
		const note = drawing && key !== null ? textBoxesNote(read!.text, drawing) : null
		const hadValues = session.values !== null
		const values = note && path ? valuesFor(ctx.plugin, service, note.text, path, note.blockFrom) : null
		session.values = values && workedOutOnce(values)
		if (hadValues || session.values) session.valuesVersion++
	}
	/** Reads the companion note again, then works the values out (`force`: even when what they read is the same). */
	const reread = async (force: boolean) => {
		const ticket = ++runs
		const pdf = ctx.pdf
		const path = pdf?.store.path ?? null
		const companion = path ? app.vault.getFileByPath(path) : null
		const text = companion ? await app.vault.cachedRead(companion) : null
		if (ticket !== runs) return
		read = pdf ? { pdf, text } : null
		work(force)
	}
	const run = (force: boolean) =>
		void reread(force).catch((error: unknown) => console.error('[Oxidian] PDFs: the values in text boxes could not be worked out', error))
	const elsewhere = debounce(() => run(true), 300, true)
	// The companion's own changes: mostly this view's saves of what the store already holds (a box's new size
	// among them), worked out only when they change what Variables reads (its properties, its words).
	const ownNote = debounce(() => run(false), 300, true)

	const unwatchPdf = watch(() => ctx.pdf, () => run(true))
	// Every change to the annotations, this view's own and those made elsewhere: at once, so a box left shows its
	// answer as it did while typed, with no moment without it.
	const unwatchTexts = watch(() => ctx.pdf?.store.companion, () => work(false))
	const metadata = app.metadataCache.on('changed', (file) => (file.path === ctx.pdf?.store.path ? ownNote() : elsewhere()))
	// (A spreadsheet read in the background, a maths answer: no metadata changes for those.)
	const arrived = onValuesArrived(app, () => elsewhere())
	const offSettings = ctx.plugin.settings.onChange(() => elsewhere())
	return () => {
		runs++
		elsewhere.cancel()
		ownNote.cancel()
		unwatchPdf()
		unwatchTexts()
		app.metadataCache.offref(metadata)
		app.workspace.offref(arrived)
		offSettings()
	}
}
