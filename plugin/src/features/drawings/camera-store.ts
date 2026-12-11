import type { App } from 'obsidian'
import type OxidianPlugin from '../../main'

/**
 * Where each person last looked in a drawing: the point at the middle of the view and the zoom. Kept in
 * Obsidian's local storage (this vault, this device), not in the note, so it isn't synced or shared:
 * everyone comes back to their own view.
 */
export interface SavedView {
	/** The drawing's point at the middle of the view. */
	cx: number
	cy: number
	zoom: number
}

const prefix = 'oxidian-drawing-view:'

export function loadView(app: App, key: string): SavedView | null {
	const value = app.loadLocalStorage(prefix + key) as unknown
	if (!value || typeof value !== 'object') return null
	const { cx, cy, zoom } = value as Record<string, unknown>
	if (![cx, cy, zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) || (zoom as number) <= 0) return null
	return { cx: cx as number, cy: cy as number, zoom: zoom as number }
}

export function saveView(app: App, key: string, view: SavedView) {
	app.saveLocalStorage(prefix + key, view)
}

/** Saved views follow their note when it's renamed, and go when it's deleted. */
export function registerViewStore(plugin: OxidianPlugin) {
	const { app } = plugin
	const keys = (path: string) => [path, `${path}|inline`]
	plugin.registerEvent(
		app.vault.on('rename', (file, old) => {
			for (const [from, to] of keys(old).map((k, i) => [k, keys(file.path)[i]])) {
				const saved = app.loadLocalStorage(prefix + from)
				if (saved === null || saved === undefined) continue
				app.saveLocalStorage(prefix + to, saved)
				app.saveLocalStorage(prefix + from, null)
			}
		})
	)
	plugin.registerEvent(
		app.vault.on('delete', (file) => {
			for (const k of keys(file.path)) app.saveLocalStorage(prefix + k, null)
		})
	)
}
