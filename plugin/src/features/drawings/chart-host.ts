/*
	──────────────────────────────
	   Charts' data, for a host
	──────────────────────────────
	What a place showing a drawing (the drawing view, an embed, a block) gives its charts: where their
	data is read from (`chartContextFor`), and a spreadsheet's chart for a pasted `![[Budget#Spending]]`
	(`findSheetChart`). The pure rules are `chart-element.ts`'s.
*/

import type { App } from 'obsidian'
import type { VariablesService } from '../variables/service'
import type { DataContext } from '../charts/resolve-data'
import { noteDataContext } from '../charts/note-data'
import { hasSheetFlag, readSheetNote } from '../sheets/format'
import { sheetChartDefinition, type PlacedSheetChart } from './chart-element'
import type { DrawingValues } from './values'

/**
 * Where a drawing's charts read their data: the note's text (its tables), values as at the end of the
 * drawing (as shapes' bound settings see them; none while Variables is off) and sheets.
 * @param path - the note holding the drawing
 * @param noteText - that note's text now
 * @param values - the drawing's values (`valuesFor`), whose evaluation is reused rather than worked out again
 * @param blockFrom - where the drawing's block starts in `noteText`, when values aren't known
 */
export function chartContextFor(app: App, service: VariablesService, path: string, noteText: string, values: DrawingValues | null, blockFrom?: number): DataContext {
	const context = noteDataContext(app, service, path, noteText, values?.at ?? blockFrom ?? 0, false)
	if (values) {
		const { evaluation } = values
		context.resolverAt = (at) => ({
			variable: (name) => evaluation.valueAt(name, at),
			reference: (target) => evaluation.resolve(target, at),
			// `{{=…}}` in a chart's data: worked out as the note works it out at that place.
			calculation: (target) => evaluation.resolve(target, at)
		})
	}
	return context
}

/**
 * A spreadsheet note's chart, by its id or title, made ready for a drawing; null when the note isn't a
 * spreadsheet or has no such chart.
 * @param note - the note as linked (`Budget`), resolved from `sourcePath`
 * @throws when the note can't be read from the vault
 */
export async function findSheetChart(app: App, note: string, name: string, sourcePath: string): Promise<PlacedSheetChart | null> {
	const file = app.metadataCache.getFirstLinkpathDest(note, sourcePath)
	if (!file || !hasSheetFlag(app.metadataCache.getFileCache(file)?.frontmatter)) return null
	const text = await app.vault.cachedRead(file)
	return sheetChartDefinition(readSheetNote(text).spreadsheet, name, note)
}
