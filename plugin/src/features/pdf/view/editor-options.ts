import type { OxidianSettings } from '../../../settings/settings'
import { drawingOptions, type CanvasFeature, type DrawingOptions } from '../../drawings/session.svelte'

/**
 * @description The drawing editor's options in a PDF view, from the plugin's settings: the drawings' own, without
 *   the grid (a PDF's pages are its paper), and the tools collapsed to the one in use while *Collapse the tools
 *   (expand on hover)* is on (Settings → PDFs).
 */
export function pdfEditorOptions(settings: OxidianSettings): DrawingOptions {
	return { ...drawingOptions(settings), grid: false, collapseTools: settings.pdf.collapseTools }
}

/**
 * The drawing editor's own views a PDF view leaves out (`DrawingHost.hiddenFeatures`): their keys do nothing in
 * it, and the command palette doesn't offer them.
 * - `grid`: a PDF's pages are its paper (`pdfEditorOptions`); Ctrl/Cmd+' would dot the pages and snap to it.
 * - `find`: the view's find (Ctrl/Cmd+F, `keys.ts`) is the one; the editor's would find only the marks' words.
 * - `minimap`: the map draws the elements alone, never the pages, so it shows marks floating in nothing; the
 *   page sidebar is a PDF's map.
 * - `fields`: its X and Y are the canvas's, not a place on a page, and its bar sits over the page field and
 *   zoom in the top left (seen in Obsidian 1.15.1).
 * Zen (Alt+Z) stays: the pages alone, without the controls, is a reading view.
 */
export const pdfHiddenFeatures: readonly CanvasFeature[] = ['grid', 'find', 'minimap', 'fields']
