import type { BoxElement, DrawingElement } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import { drawingTextResults, plainDrawingText } from '../../drawings/text'
import type { DrawingValues } from '../../drawings/values'
import { isArriving, pendingJob } from '../../variables/expression'
import { readsOtherNote, targetReadsOtherNote } from '../../variables/other-notes'
import { scan } from '../../variables/scan'
import type { VariablesService } from '../../variables/service'
import type { ShownText } from '../save/save-context'
import { plainText } from '../write/drawing-items'

/*
	What a PDF's text boxes and shape labels say in something made of it, a copy, a print (`extension.ts`) or pictures of
	its pages (`pictures.ts`): plain words, from the values worked out for them (`follow.ts`).
*/

/** What is read of a text box or shape label. */
export type TextElement = Pick<BoxElement, 'id' | 'text'>

/**
 * A PDF's text boxes and shape labels as plain text, their Markdown marks taken away.
 * @param path - the companion note's path: what they are read as part of
 * @param values - those worked out for the texts; null for texts shown as typed
 * @returns each element's text and what to say of it
 */
export function shownWith(plugin: OxidianPlugin, service: VariablesService, path: string, values: DrawingValues | null): (element: TextElement) => ShownText {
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

/** How long something being made waits for values that aren't ready, and how often it looks. */
const longestWait = 4000
const lookEvery = 100

/**
 * Waits until the values of all of a PDF's text boxes and shape labels are there, a few seconds at most: asking for them
 * starts what they need. Answers that gave up aren't waited for.
 * @param now - the texts and the values worked out for them, asked at each look; null when there's nothing to wait for
 */
export async function valuesThere(plugin: OxidianPlugin, now: () => { texts: readonly DrawingElement[]; values: DrawingValues | null } | null): Promise<void> {
	for (const until = performance.now() + longestWait; performance.now() < until; ) {
		const current = now()
		const arriving = ({ id, text }: DrawingElement & { text?: string }) => {
			const results = drawingTextResults(plugin, text ?? '', id, current!.values)
			return !results || results.some(isArriving)
		}
		// (Every one is asked, so that all that's missing is fetched at once.)
		if (!current?.texts.filter(arriving).length) return
		await new Promise((resolve) => window.setTimeout(resolve, lookEvery))
	}
}
