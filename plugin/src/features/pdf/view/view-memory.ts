import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { pdfLayouts, pdfThemeModes, type PdfLayout, type PdfSettings, type PdfThemeMode } from '../../../settings/settings'

/*
	Where each device last looked in a PDF, and how it showed it: the point at the middle of the view, the zoom,
	the layout, the fit, the page look and the view's turn. Kept in Obsidian's local storage (this vault, this
	device), not synced: everyone comes back to their own view, as with drawings (`camera-store.ts`). A link with
	`#page=` (or any target, `core/link.ts`) overrides it. The page look chosen here is also how the PDF's
	embeds look on this device (`pageMode`, `onModeChosen`).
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
	/**
	 * *Room to write* (0, 0.5 or 1 of a page's width) while the PDF has no companion note; the note's header
	 * keeps it once there is one (design → A PDF without a companion note).
	 */
	roomToWrite?: number
}

const prefix = 'oxidian-pdf-view:'

/** Reads a stored memory, dropping anything malformed (older versions, hand edits). */
export function readMemory(value: unknown): PdfViewMemory | null {
	if (!value || typeof value !== 'object') return null
	const { cx, cy, zoom, layout, fit, mode, rotation, roomToWrite } = value as Record<string, unknown>
	if (![cx, cy, zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) || (zoom as number) <= 0) return null
	const memory: PdfViewMemory = { cx: cx as number, cy: cy as number, zoom: zoom as number }
	if (pdfLayouts.includes(layout as PdfLayout)) memory.layout = layout as PdfLayout
	if (pdfFits.includes(fit as PdfFit)) memory.fit = fit as PdfFit
	if (pdfThemeModes.includes(mode as PdfThemeMode)) memory.mode = mode as PdfThemeMode
	if (rotation === 0 || rotation === 90 || rotation === 180 || rotation === 270) memory.rotation = rotation
	if (roomToWrite === 0.5 || roomToWrite === 1) memory.roomToWrite = roomToWrite
	return memory
}

/** This device's view of a PDF; null when it has none. */
export function loadMemory(app: App, path: string): PdfViewMemory | null {
	return readMemory(app.loadLocalStorage(prefix + path))
}

/** Heard when a PDF's page look is chosen on this device (`onModeChosen`). */
const modeListeners = new Set<(path: string) => void>()

/** Keeps this device's view of a PDF; a page look that changed is told to `onModeChosen` listeners. */
export function saveMemory(app: App, path: string, memory: PdfViewMemory): void {
	const before = loadMemory(app, path)?.mode
	app.saveLocalStorage(prefix + path, memory)
	if (memory.mode !== before) for (const listener of modeListeners) listener(path)
}

/** Hears the page look chosen for a PDF on this device change (embeds follow it). Returns a function that stops it. */
export function onModeChosen(listener: (path: string) => void): () => void {
	modeListeners.add(listener)
	return () => modeListeners.delete(listener)
}

/**
 * The page look a PDF shows in: the one chosen for it on this device, else the settings' for the theme.
 * @param remembered - this device's choice for the PDF (`PdfViewMemory.mode`)
 */
export function pageMode(settings: Pick<PdfSettings, 'darkMode' | 'lightMode'>, dark: boolean, remembered: PdfThemeMode | undefined): PdfThemeMode {
	return remembered ?? (dark ? settings.darkMode : settings.lightMode)
}

/** Memories follow their PDF when it's renamed, and go when it's deleted. */
export function registerMemoryStore(plugin: OxidianPlugin): void {
	followPaths(plugin, prefix)
}

/**
 * Keeps what's stored in local storage under `prefix` + a file's path with the file: moved when it's renamed,
 * dropped when it's deleted (the view's memories here, the layers shown in `layer-toggles.ts`).
 */
export function followPaths(plugin: OxidianPlugin, prefix: string): void {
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
