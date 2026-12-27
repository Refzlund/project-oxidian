import { debounce } from 'obsidian'
import type { ParsedDrawing } from '@oxidian/drawing/format'
import type OxidianPlugin from '../../../main'
import { onValuesArrived } from '../../../shared/values-arrived'
import { valuesFor } from '../../drawings/text'
import type { DrawingValues } from '../../drawings/values'
import type { Result } from '../../variables/expression'
import type { VariablesService } from '../../variables/service'
import { textBoxesKey, textBoxesNote } from './note'

/** A PDF whose texts' values are followed, as it is now. */
export interface FollowedPdf {
	/** The PDF as opened: for another one the companion note is read again before anything is worked out. */
	pdf: object
	/** Its companion note's path (there may be no such note yet). */
	path: string
	/** Its text boxes and shape labels now, in world positions (their reading order is the pages'). */
	texts(): ParsedDrawing
}

/** A PDF's values being followed (`followTexts`). */
export interface Following {
	/** The texts may have changed: worked out at once, against the companion note as last read. */
	textsChanged(): void
	/** Another PDF, or the first: its companion note is read, then its values are worked out. */
	pdfChanged(): void
	/** Stops, and lets go of everything listened to. */
	stop(): void
}

/**
 * Keeps the values of a PDF's text boxes and shape labels current, for a view (`extension.ts`) or its embeds
 * (`embeds.ts`): works them out as the drawing view does, again when another note's metadata changes (its values),
 * when the companion's own text changes what Variables reads (its properties, its words), when values arrive in the
 * background, and when the settings change. Nothing is worked out for a change Variables doesn't read (`textBoxesKey`).
 * @param now - the PDF, asked each time; null while there is none
 * @param show - given the values each time they are worked out; null when there are none to show
 */
export function followTexts(plugin: OxidianPlugin, service: VariablesService, now: () => FollowedPdf | null, show: (values: DrawingValues | null) => void): Following {
	const { app } = plugin
	/** Counts reads of the companion, so a slow one that's been overtaken drops its result. */
	let runs = 0
	/**
	 * What Variables read for the values shown (`textBoxesKey`, and the companion's properties), so a change it doesn't
	 * read (a stroke drawn, a box sized to its text, moved or coloured) works nothing out again and leaves every box as
	 * drawn.
	 * → GOTCHA: the properties as Obsidian has them, not only as the note's text says: values are read from Obsidian's,
	 *   which come a moment after a note is written, and by then its text may have been read already.
	 */
	let lastKey: string | null = null
	/**
	 * The companion note's text as last read (null: the PDF has none yet), and the PDF it was read for. The texts'
	 * changes are worked out against it at once; it's read again whenever a note's metadata changes, which its
	 * own properties and words changing (and its saves) do.
	 */
	let read: { pdf: object; text: string | null } | null = null

	/** Works the values out from the texts now and the companion as last read. `force`: even when the note is the same. */
	const work = (force: boolean) => {
		const current = now()
		// (Before the companion is read for this PDF, nothing: `reread` works them out once it is.)
		if (current && read?.pdf !== current.pdf) return
		const drawing = current ? current.texts() : null
		const boxes = drawing ? textBoxesKey(read!.text, drawing) : null
		const companion = boxes !== null && current ? app.vault.getFileByPath(current.path) : null
		const key = boxes === null ? null : JSON.stringify([boxes, companion && service.frontmatterOf(companion)])
		if (!force && key === lastKey) return
		lastKey = key
		const note = drawing && key !== null ? textBoxesNote(read!.text, drawing) : null
		const values = note && current ? valuesFor(plugin, service, note.text, current.path, note.blockFrom) : null
		show(values && workedOutOnce(values))
	}
	/** Reads the companion note again, then works the values out (`force`: even when what they read is the same). */
	const reread = async (force: boolean) => {
		const ticket = ++runs
		const current = now()
		const companion = current ? app.vault.getFileByPath(current.path) : null
		const text = companion ? await app.vault.cachedRead(companion) : null
		if (ticket !== runs) return
		read = current ? { pdf: current.pdf, text } : null
		work(force)
	}
	const run = (force: boolean) =>
		void reread(force).catch((error: unknown) => console.error('[Oxidian] PDFs: the values in text boxes could not be worked out', error))
	const elsewhere = debounce(() => run(true), 300, true)
	// The companion's own changes: mostly this device's saves of what is already shown (a box's new size
	// among them), worked out only when they change what Variables reads (its properties, its words).
	const ownNote = debounce(() => run(false), 300, true)

	const metadata = app.metadataCache.on('changed', (file) => (file.path === now()?.path ? ownNote() : elsewhere()))
	// (A spreadsheet read in the background, a maths answer: no metadata changes for those.)
	const arrived = onValuesArrived(app, () => elsewhere())
	const offSettings = plugin.settings.onChange(() => elsewhere())
	return {
		textsChanged: () => work(false),
		pdfChanged: () => run(true),
		stop() {
			runs++
			elsewhere.cancel()
			ownNote.cancel()
			app.metadataCache.offref(metadata)
			app.workspace.offref(arrived)
			offSettings()
		}
	}
}

/**
 * Values whose `{{…}}` are each worked out once, by whoever asks first: a `{{=RAND()}}` or `{{=NOW()}}` is worked out when
 * it's drawn, from numbers and a clock any note's change draws afresh, so a print asking later would say another value
 * than the box still shows. Errors are asked again: a value may have arrived since.
 */
export function workedOutOnce(values: DrawingValues): DrawingValues {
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
