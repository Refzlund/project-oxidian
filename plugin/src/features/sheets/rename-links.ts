/*
	──────────────────────────────
	   Renaming a sheet elsewhere
	──────────────────────────────
	When a tab is renamed, what names it in other notes follows, the way renaming a frame does in
	drawings: links (`[[Budget#Old name]]`, `![[Budget#Old name]]`) through drawings' `followFrameRename`,
	and cell references (`{{Budget:'Old name'!A1}}`) here. The sheet view and embeds both call
	`followSheetRename`.
*/

import type { App, TFile } from 'obsidian'
import { followFrameRename } from '../drawings/host-helpers'
import { quoteSheetName } from './address'
import { parseReference } from '../variables/reference'
import { whileWorking } from '../../shared/held-work'

/** `{{…}}` with its inside (no braces in it). */
const referencePattern = /\{\{([^{}]+?)\}\}/g

/**
 * A note's text with references to cells of a renamed sheet changed to the new name: `{{Budget:'Old'!A1}}`
 * → `{{Budget:New!A1}}`. Only references whose note `isTarget` (resolves to the spreadsheet) and whose
 * sheet is `from` (without regard to case) change; options after `|` stay.
 */
export function renameSheetInReferences(text: string, isTarget: (note: string) => boolean, from: string, to: string): { text: string; changed: number } {
	let changed = 0
	const wanted = from.toLowerCase()
	const next = text.replace(referencePattern, (whole, inner: string) => {
		const target = parseReference(inner)
		if (!target || target.kind !== 'property' || !target.cells || !target.note) return whole
		if (target.cells.sheet?.toLowerCase() !== wanted || !isTarget(target.note)) return whole
		const colon = inner.indexOf(':')
		const rest = inner.slice(colon + 1)
		const renamed = rest.replace(/^(\s*)('(?:[^']|'')+'|[^!|]+)!/, (_m, space: string) => `${space}${quoteSheetName(to)}!`)
		if (renamed === rest) return whole
		changed++
		return `{{${inner.slice(0, colon + 1)}${renamed}}}`
	})
	return { text: next, changed }
}

/**
 * A tab of the spreadsheet note `file` was renamed: links to it (`[[Budget#Old]]`, `![[Budget#Old]]`) and
 * cell references (`{{Budget:'Old'!A1}}`) in every note follow.
 * @param notify - says how many changed, or that some couldn't be (Obsidian's Notice, with an undo for the links)
 */
export async function followSheetRename(app: App, file: TFile, from: string, to: string, notify: (text: string, undo?: () => void) => void): Promise<void> {
	await followFrameRename(app, file, from, to, notify)
	try {
		const n = await whileWorking('references being changed', () => updateSheetReferences(app, file, from, to))
		// Undo names the old sheet again. (A reference to the new name from before the rename turns back too;
		// no sheet had that name then, so it pointed nowhere.)
		const undo = () =>
			void updateSheetReferences(app, file, to, from)
				.then((back) => notify(`Oxidian: ${back} cell reference${back === 1 ? '' : 's'} changed back to “${from}”.`))
				.catch((error: unknown) => {
				console.error('[Oxidian] Spreadsheet: could not undo the reference changes', error)
				notify("Oxidian: the reference changes couldn't all be undone.")
			})
		if (n) notify(`Oxidian: updated ${n} cell reference${n === 1 ? '' : 's'} to the renamed sheet.`, undo)
	} catch (error) {
		console.error('[Oxidian] Spreadsheet: could not update references to a renamed sheet', error)
		notify("Oxidian: references to the renamed sheet couldn't all be updated.")
	}
}

/** Follows a sheet rename in every note's `{{Note:'Sheet'!A1}}` references; returns how many changed. */
export async function updateSheetReferences(app: App, file: TFile, from: string, to: string): Promise<number> {
	let total = 0
	const wanted = from.toLowerCase()
	for (const note of app.vault.getMarkdownFiles()) {
		const text = await app.vault.cachedRead(note)
		if (!text.includes('{{') || !text.toLowerCase().includes(wanted)) continue
		const isTarget = (name: string) => app.metadataCache.getFirstLinkpathDest(name, note.path)?.path === file.path
		if (!renameSheetInReferences(text, isTarget, from, to).changed) continue
		await app.vault.process(note, (current) => {
			const result = renameSheetInReferences(current, isTarget, from, to)
			total += result.changed
			return result.text
		})
	}
	return total
}
