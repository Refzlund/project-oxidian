import type { TFile } from 'obsidian'
import type OxidianPlugin from '../main'

/*
	──────────────────────────────
	      Embeds of note kinds
	──────────────────────────────
	Obsidian draws `![[Note]]` with the embed creator registered for `md` (`app.embedRegistry`, not
	public). It's wrapped ONCE, and each note kind (drawings, spreadsheets) adds a handler, so the
	kinds never wrap each other.

	→ GOTCHA: without the registry, notes embed as their text (their blocks are still drawn by the
	  code block processors). A warning says so once.
*/

/** The `ctx` Obsidian passes to an embed creator. */
export interface EmbedContext {
	containerEl: HTMLElement
}

/** Obsidian's creator for a file extension's embeds. `file` is null when Obsidian asks for one without a file (the drawings take its editor class that way). */
type EmbedCreator = (ctx: EmbedContext, file: TFile | null, subpath: string) => unknown

/** One kind's embeds. */
export interface EmbedHandler {
	/** Whether this kind draws the embed of this file (and the kind is on). */
	matches(file: TFile): boolean
	/** Creates the embed component (as Obsidian's own creators do). */
	create(ctx: EmbedContext, file: TFile, subpath: string): unknown
}

const handlers = new WeakMap<OxidianPlugin, EmbedHandler[]>()

/** Adds a handler for some notes' embeds, installing the shared wrapper on first use. Returns false when Obsidian's registry wasn't found. */
export function registerEmbedHandler(plugin: OxidianPlugin, handler: EmbedHandler, what: string): boolean {
	const existing = handlers.get(plugin)
	if (existing) {
		existing.push(handler)
		return true
	}

	const registry = (plugin.app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedCreator> } }).embedRegistry
	const byExtension = registry?.embedByExtension
	const original = byExtension?.md
	if (!byExtension || typeof original !== 'function') {
		console.warn(`[Oxidian] ${what}: Obsidian’s embed registry was not found, so these notes embed as their text.`)
		return false
	}

	const list = [handler]
	handlers.set(plugin, list)
	const wrapper: EmbedCreator = function (this: unknown, ctx, file, subpath) {
		// No file: no kind of ours can draw it (and the matchers read `file.extension`), so Obsidian's own.
		const match = file ? list.find((h) => h.matches(file)) : undefined
		if (file && match) return match.create(ctx, file, subpath ?? '')
		return original.call(this, ctx, file, subpath)
	}
	byExtension.md = wrapper
	plugin.register(() => {
		if (byExtension.md === wrapper) byExtension.md = original
		handlers.delete(plugin)
	})
	return true
}
