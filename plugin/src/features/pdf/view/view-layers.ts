import { tools } from '../../drawings/tools'
import { clearAreaToolId } from './area-marks'
import { markTools } from './host-tools'

/*
	──────────────────────────────
	   Showing and hiding layers
	──────────────────────────────
	The display menu's *Show* toggles (design → The controls: "show/hide layers"): the layers, which tools draw
	on each, and how a PDF's hidden layers are stored. Pure: `layer-toggles.ts` wires them into the view.

	→ KEY: hiding is only a way of looking: the companion note doesn't change. Picking a tool that draws on a
	  hidden layer shows it again, so the eraser never erases what can't be seen and new ink never vanishes.
*/

/** The layers the display menu shows or hides, in its order. */
export const viewLayers = ['highlights', 'ink', 'covers', 'forms'] as const
/** One layer the display menu shows or hides (`viewLayers`). */
export type ViewLayer = (typeof viewLayers)[number]

/** What each layer holds, in words: its display-menu toggle is *Show* this. */
export const layerNames: Record<ViewLayer, string> = {
	highlights: 'highlights',
	ink: 'ink, shapes and text boxes',
	covers: 'cleared areas',
	forms: 'form fields'
}

/** The editor's tools that only look and select: they draw on no layer. */
const pointerTools = new Set(['select', 'hand'])

/**
 * The layer a tool draws on or changes, so picking it shows that layer again; null for tools that change none
 * (pointers, text selection, zoom to area, *Redact*, whose marks aren't a layer here).
 * @param moreInk - other tools that put drawing elements on the pages (the snippets' tool)
 */
export function layerOfTool(tool: string, moreInk: readonly string[] = []): ViewLayer | null {
	if (markTools.some((mark) => mark.id === tool)) return 'highlights'
	if (tool === clearAreaToolId) return 'covers'
	if (moreInk.includes(tool) || tools.some((own) => own.id === tool && !pointerTools.has(own.id))) return 'ink'
	return null
}

/** A PDF's hidden layers as stored (in local storage), anything else in it dropped; none when it isn't a list. */
export function readHidden(value: unknown): ViewLayer[] {
	if (!Array.isArray(value)) return []
	return viewLayers.filter((layer) => value.includes(layer))
}

/** The hidden layers once one is toggled: shown when it was hidden, else hidden; in the menu's order. */
export function toggled(hidden: readonly ViewLayer[], layer: ViewLayer): ViewLayer[] {
	const now = !hidden.includes(layer)
	return viewLayers.filter((each) => (each === layer ? now : hidden.includes(each)))
}

/** The class on the view's element that hides a layer (the CSS is at the end of `styles.css`). */
export const hiddenClass = (layer: ViewLayer) => `oxidian-pdf-hide-${layer}`
