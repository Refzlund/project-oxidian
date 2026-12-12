import type { App } from 'obsidian'
import type { VariablesService } from '../variables/service'
import type { DataContext, RangeTarget } from './resolve-data'
import type { Result } from '../variables/expression'
import type { Evaluation } from '../variables/evaluate'
import type { VolatilePlaces } from '../variables/volatile'

/**
 * A chart's or plot's data context in a note, with what RAND and NOW read there, by place: the note's
 * (`VariablesService.volatileAt`), so drawing it again, as each answer that arrives does, reads the same
 * ones and asks for the same jobs.
 */
export interface NoteDataContext extends DataContext {
	volatileAt?: VolatilePlaces
}

/**
 * What resolving a chart's data needs, for a chart in a note: the note's values (when Variables is on)
 * and its sheets (when the spreadsheet feature has set `service.cellReader`).
 * @param path - the note holding the chart
 * @param noteText - its text now (the open editor's, which may not be saved yet)
 * @param position - where the chart's block starts in that text
 * @param variablesOn - whether the Variables feature is on; off, expressions in cells stay as written
 */
export function noteDataContext(app: App, service: VariablesService, path: string, noteText: string, position: number, variablesOn: boolean): NoteDataContext {
	const context: NoteDataContext = {
		position,
		noteText,
		readRange: (target) => readRange(app, service, path, target),
		volatileAt: (place) => service.volatileAt(path, `${position} ${place}`)
	}
	if (variablesOn) {
		// (Worked out on first use: a chart reading a sheet never needs the note's values.)
		let evaluation: Evaluation | null = null
		// As a calculation at that place reads the note: `{{=…}}` worked out there, an unassigned `$x` an unknown.
		context.resolverAt = (at) => {
			evaluation ??= service.evaluate(service.scan(noteText, path), path)
			return evaluation.resolverAt(at)
		}
	}
	return context
}

/** A sheet's range, through the spreadsheet feature's reader, with a readable error when it can't be read. */
function readRange(app: App, service: VariablesService, path: string, target: RangeTarget): Result {
	const reader = service.cellReader
	if (!reader) return { error: "Sheet ranges can't be read yet: turn on Spreadsheets and give them a moment to load." }
	const file = app.metadataCache.getFirstLinkpathDest(target.note, path)
	if (!file) return { error: `No note "${target.note}"` }
	return reader(file, target.cells) ?? { error: `"${target.note}" isn't a spreadsheet, so it has no cells to chart.` }
}

