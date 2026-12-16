import type { OxidianSettings } from '../../../settings/settings'
import { drawingOptions, type DrawingOptions } from '../../drawings/session.svelte'

/**
 * @description The drawing editor's options in a PDF view, from the plugin's settings: the drawings' own, without
 *   the grid (a PDF's pages are its paper), and the tools collapsed to the one in use while *Collapse the tools
 *   (expand on hover)* is on (Settings → PDFs).
 */
export function pdfEditorOptions(settings: OxidianSettings): DrawingOptions {
	return { ...drawingOptions(settings), grid: false, collapseTools: settings.pdf.collapseTools }
}
