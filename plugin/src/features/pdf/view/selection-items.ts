import type { UserRect } from '../core/types'
import { commentHooks, type PdfSelectionItem, type PdfViewExtension } from './extensions'
import { pdfLink } from './link-format'
import type { PdfTextSelection } from './text-selection'

/*
	The selection pop-up's own items that aren't about quoting (`quotes.ts` has those): *Comment* (the comments
	adapter's hook, offered once there is one), *Copy region* (an embed of the selection's box) and *Search
	vault*. Registered through the extension API like any feature's (`index.ts`).
*/

/** The box around a page part's lines, rounded outwards to whole points: what *Copy region* embeds. */
export function regionOf(quads: readonly UserRect[]): UserRect | null {
	if (!quads.length) return null
	return [Math.floor(Math.min(...quads.map((q) => q[0]))), Math.floor(Math.min(...quads.map((q) => q[1]))), Math.ceil(Math.max(...quads.map((q) => q[2]))), Math.ceil(Math.max(...quads.map((q) => q[3])))]
}

/** What Obsidian's search is given for selected words: one exact phrase, quotes in it dropped, kept short. */
export function searchQuery(text: string): string {
	const words = text.replace(/["\s]+/g, ' ').trim()
	const short = words.length > 120 ? words.slice(0, 120).replace(/\s+\S*$/, '') : words
	return `"${short}"`
}

const comment: PdfSelectionItem = {
	id: 'comment',
	label: 'Comment',
	icon: 'lucide-message-square-plus',
	order: 10,
	when: () => commentHooks().length > 0,
	run: (selection, ctx) => {
		for (const hook of commentHooks()) hook(selection, ctx)
	}
}

/** *Copy region*'s id: Ctrl/Cmd+Shift+C over a selection runs it (`popup-input.ts`). */
export const copyRegionItemId = 'copy-region'

const copyRegion: PdfSelectionItem = {
	id: copyRegionItemId,
	label: 'Copy region (an embed of this part of the page)',
	icon: 'lucide-crop',
	order: 50,
	when: (selection) => !!selection.parts[0]?.quads.length,
	run: (selection: PdfTextSelection, ctx) => {
		const part = selection.parts[0]
		const rect = part && regionOf(part.quads)
		if (!rect || !ctx.file) return
		ctx.copy(pdfLink(ctx.app, ctx.file, { page: part.page, rect }, undefined, true), 'Region copied')
	}
}

const searchVault: PdfSelectionItem = {
	id: 'search-vault',
	label: 'Search the vault for this',
	icon: 'lucide-search',
	order: 70,
	when: (selection) => !!selection.text.trim(),
	run: (selection, ctx) => {
		const search = (ctx.app as unknown as { internalPlugins?: { getPluginById(id: string): { enabled?: boolean; instance?: { openGlobalSearch?(query: string): void } } | null } }).internalPlugins?.getPluginById('global-search')
		search?.instance?.openGlobalSearch?.(searchQuery(selection.text))
	}
}

/** The pop-up's own items (see the file's notes). */
export const selectionItemsExtension: PdfViewExtension = { id: 'pdf-selection-items', selectionItems: [comment, copyRegion, searchVault] }
