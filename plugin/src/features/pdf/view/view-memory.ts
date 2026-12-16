import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { pdfLayouts, pdfScrollings, pdfThemeModes, type PdfLayout, type PdfScrolling, type PdfSettings, type PdfThemeMode } from '../../../settings/settings'

/*
	Where each device last looked in a PDF, and how it showed it: the point at the middle of the view, the zoom,
	the layout, the fit, how it scrolls, the page look and the view's turn (of every page, and of pages turned on their own:
	design → The canvas, "Rotate view per page or for all pages"; view only, the PDF is never changed). Kept in Obsidian's local storage (this vault, this
	device), not synced: everyone comes back to their own view, as with drawings (`camera-store.ts`). A link with
	`#page=` (or any target, `core/link.ts`) overrides it. The page look chosen here (only while the PDF has no
	companion note: then the note keeps it, for every device) is also how the PDF's embeds look on this device
	(`chosenLook`, `pageMode`, `onModeChosen`).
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
	/** How the view scrolls over the pages (the display menu, `page-scroll.ts`); the settings' when missing. */
	scrolling?: PdfScrolling
	/**
	 * The page look chosen for this PDF while it has no companion note; the note's `look` wins once there is
	 * one (`chosenLook`), and the settings' default for the theme when neither has one.
	 */
	mode?: PdfThemeMode
	/** The view's turn of every page, clockwise degrees (0, 90, 180, 270). */
	rotation?: number
	/**
	 * Pages turned on their own, on top of `rotation`: page number (1-based) → clockwise degrees (90, 180, 270).
	 * → NOTE: kept by page number, so a page tool that moves pages leaves a turn on the page now at that number.
	 */
	pageTurns?: Record<string, number>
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
	const { cx, cy, zoom, layout, fit, scrolling, mode, rotation, pageTurns, roomToWrite } = value as Record<string, unknown>
	if (![cx, cy, zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) || (zoom as number) <= 0) return null
	const memory: PdfViewMemory = { cx: cx as number, cy: cy as number, zoom: zoom as number }
	if (pdfLayouts.includes(layout as PdfLayout)) memory.layout = layout as PdfLayout
	if (pdfFits.includes(fit as PdfFit)) memory.fit = fit as PdfFit
	if (pdfScrollings.includes(scrolling as PdfScrolling)) memory.scrolling = scrolling as PdfScrolling
	if (pdfThemeModes.includes(mode as PdfThemeMode)) memory.mode = mode as PdfThemeMode
	if (rotation === 0 || rotation === 90 || rotation === 180 || rotation === 270) memory.rotation = rotation
	const turns = readPageTurns(pageTurns)
	if (turns) memory.pageTurns = turns
	if (roomToWrite === 0.5 || roomToWrite === 1) memory.roomToWrite = roomToWrite
	return memory
}

/** Pages' own turns as stored, keeping only a page number with a quarter turn; undefined for none. */
function readPageTurns(value: unknown): Record<string, number> | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const turns = Object.entries(value).filter(([page, turn]) => /^[1-9]\d*$/.test(page) && (turn === 90 || turn === 180 || turn === 270))
	return turns.length ? Object.fromEntries(turns) : undefined
}

/** A turn in degrees as one of 0, 90, 180, 270. */
const quarter = (degrees: number) => (((Math.round(degrees / 90) * 90) % 360) + 360) % 360

/**
 * Each page's turn as the view shows it: the turn of every page, plus the page's own.
 * @param count - the PDF's pages
 * @returns index 0 = page 1
 */
export function pageTurnsFor(memory: Pick<PdfViewMemory, 'rotation' | 'pageTurns'> | null, count: number): number[] {
	const all = memory?.rotation ?? 0
	return Array.from({ length: count }, (_, i) => quarter(all + (memory?.pageTurns?.[String(i + 1)] ?? 0)))
}

/**
 * Each page's turn as a PDF editor shows it: the view's (`pageTurnsFor`), but none in an embed edited in place,
 * as it shows no turn of the whole view either: the embed's picture shows the pages upright, so editing it
 * mustn't turn them.
 * @param inEmbed - whether the editor is an embed's
 * @returns index 0 = page 1
 */
export function shownTurns(memory: Pick<PdfViewMemory, 'rotation' | 'pageTurns'> | null, count: number, inEmbed: boolean): number[] {
	return pageTurnsFor(inEmbed ? null : memory, count)
}

/**
 * Pages' own turns with one page turned a further quarter. A page back to no turn of its own is dropped, and
 * no pages left gives undefined (nothing stored).
 */
export function turnedPage(turns: Readonly<Record<string, number>> | undefined, page: number, by: 90 | -90): Record<string, number> | undefined {
	const next = { ...turns }
	const turn = quarter((next[String(page)] ?? 0) + by)
	if (turn) next[String(page)] = turn
	else delete next[String(page)]
	return Object.keys(next).length ? next : undefined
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
 * The look chosen for a PDF, if any: its companion note's (`CompanionHeader.look`, on every device), else this
 * device's from before the PDF had a note (`PdfViewMemory.mode`). An unknown look in the note counts as none.
 * @param header - the companion note's header; null or undefined while the PDF has none
 */
export function chosenLook(header: { look?: unknown } | null | undefined, memory: Pick<PdfViewMemory, 'mode'> | null | undefined): PdfThemeMode | undefined {
	const own = header?.look
	return pdfThemeModes.includes(own as PdfThemeMode) ? (own as PdfThemeMode) : memory?.mode
}

/**
 * The page look a PDF shows in: the one chosen for it (`chosenLook`), else the settings' for the theme.
 * @param remembered - the PDF's own look (`chosenLook`)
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
