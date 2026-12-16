import type { TFile } from 'obsidian'
import type OxidianPlugin from '../main'

/*
	──────────────────────────────
	      Embeds of file kinds
	──────────────────────────────
	Obsidian draws `![[Note]]` with the embed creator registered for the file's extension
	(`app.embedRegistry.embedByExtension`, not public): `md` for notes, `pdf` for PDFs. Reading view, Live
	Preview, hover previews and Canvas file cards all go through it. Each extension's creator is wrapped
	ONCE, and each kind (drawings, spreadsheets, PDFs) adds a handler, so the kinds never wrap each other.

	→ GOTCHA: without the registry, files embed as Obsidian draws them (notes as their text; their blocks are
	  still drawn by the code block processors). A warning says so once per extension.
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

/** Each plugin's handlers, by extension. */
const handlers = new WeakMap<OxidianPlugin, Map<string, EmbedHandler[]>>()

/**
 * Adds a handler for some files' embeds, wrapping Obsidian's creator for that extension on first use.
 * Handlers of one extension are asked in the order they were added; the first that matches draws the embed.
 *
 * @param what - the feature, named in the warning when the registry isn't found.
 * @param extension - the files' extension (`md` notes, `pdf`).
 * @returns false when Obsidian's registry, or its creator for the extension, wasn't found.
 */
export function registerEmbedHandler(plugin: OxidianPlugin, handler: EmbedHandler, what: string, extension = 'md'): boolean {
	const byPlugin = handlers.get(plugin) ?? new Map<string, EmbedHandler[]>()
	const existing = byPlugin.get(extension)
	if (existing) {
		existing.push(handler)
		return true
	}

	const registry = (plugin.app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedCreator> } }).embedRegistry
	const byExtension = registry?.embedByExtension
	const original = byExtension?.[extension]
	if (!byExtension || typeof original !== 'function') {
		console.warn(`[Oxidian] ${what}: Obsidian’s embed registry for .${extension} files was not found, so they embed as Obsidian draws them.`)
		return false
	}

	const list = [handler]
	byPlugin.set(extension, list)
	if (!handlers.has(plugin)) handlers.set(plugin, byPlugin)
	const wrapper: EmbedCreator = function (this: unknown, ctx, file, subpath) {
		// No file: no kind of ours can draw it (and the matchers read the file), so Obsidian's own.
		const match = file ? list.find((h) => h.matches(file)) : undefined
		if (file && match) return match.create(ctx, file, subpath ?? '')
		return original.call(this, ctx, file, subpath)
	}
	byExtension[extension] = wrapper
	plugin.register(() => {
		if (byExtension[extension] === wrapper) byExtension[extension] = original
		byPlugin.delete(extension)
		if (!byPlugin.size) handlers.delete(plugin)
	})
	return true
}
