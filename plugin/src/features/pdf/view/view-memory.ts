import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { pdfLayouts, pdfThemeModes, type PdfLayout, type PdfThemeMode } from '../../../settings/settings'

/*
	Where each device last looked in a PDF, and how it showed it: the point at the middle of the view, the zoom,
	the layout, the fit, the page look and the view's turn. Kept in Obsidian's local storage (this vault, this
	device), not synced: everyone comes back to their own view, as with drawings (`camera-store.ts`). A link with
	`#page=` overrides it.
*/

/** How the zoom follows the pane: re-applied on resize until the person zooms by hand (then `free`). */
export const pdfFits = ['width', 'page', 'height', 'actual', 'free'] as const
export type PdfFit = (typeof pdfFits)[number]

/** One device's view of one PDF. */
export interface PdfViewMemory {
	/** The world point (points) at the middle of the view. */
	cx: number
	cy: number
	zoom: number
	layout?: PdfLayout
	fit?: PdfFit
	/** The page look chosen for this PDF; the settings' default for the theme when missing. */
	mode?: PdfThemeMode
	/** The view's turn of every page, clockwise degrees (0, 90, 180, 270). */
	rotation?: number
}

const prefix = 'oxidian-pdf-view:'

/** Reads a stored memory, dropping anything malformed (older versions, hand edits). */
export function readMemory(value: unknown): PdfViewMemory | null {
	if (!value || typeof value !== 'object') return null
	const { cx, cy, zoom, layout, fit, mode, rotation } = value as Record<string, unknown>
	if (![cx, cy, zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) || (zoom as number) <= 0) return null
	const memory: PdfViewMemory = { cx: cx as number, cy: cy as number, zoom: zoom as number }
	if (pdfLayouts.includes(layout as PdfLayout)) memory.layout = layout as PdfLayout
	if (pdfFits.includes(fit as PdfFit)) memory.fit = fit as PdfFit
	if (pdfThemeModes.includes(mode as PdfThemeMode)) memory.mode = mode as PdfThemeMode
	if (rotation === 0 || rotation === 90 || rotation === 180 || rotation === 270) memory.rotation = rotation
	return memory
}

/** This device's view of a PDF; null when it has none. */
export function loadMemory(app: App, path: string): PdfViewMemory | null {
	return readMemory(app.loadLocalStorage(prefix + path))
}

export function saveMemory(app: App, path: string, memory: PdfViewMemory): void {
	app.saveLocalStorage(prefix + path, memory)
}

/** Memories follow their PDF when it's renamed, and go when it's deleted. */
export function registerMemoryStore(plugin: OxidianPlugin): void {
	const { app } = plugin
	plugin.registerEvent(
		app.vault.on('rename', (file, old) => {
			const saved = app.loadLocalStorage(prefix + old)
			if (saved === null || saved === undefined) return
			app.saveLocalStorage(prefix + file.path, saved)
			app.saveLocalStorage(prefix + old, null)
		})
	)
	plugin.registerEvent(app.vault.on('delete', (file) => app.saveLocalStorage(prefix + file.path, null)))
}

/**
 * The page a link's subpath names (`#page=3`, read as Obsidian's own viewer reads it: the leading whole number,
 * so `#page=3-5` is page 3); null when it names none.
 * → TODO(pdf-integration): pdf-core's `core/link.ts` parses every form (`selection=`, `rect=`, `id=`).
 */
export function pageOfSubpath(subpath: string): number | null {
	const params = new URLSearchParams(subpath.replace(/^#/, ''))
	const page = Number.parseInt(params.get('page') ?? '', 10)
	return Number.isFinite(page) && page >= 1 ? page : null
}
