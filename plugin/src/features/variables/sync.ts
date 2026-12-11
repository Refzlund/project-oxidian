import { debounce, type CachedMetadata, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { getProperty, isPlainObject, keyInNote } from '../../shared/frontmatter'
import { pendingJob } from './expression'
import { nextVariables } from './frontmatter'
import { exactVariablesProperty } from './saved-values'
import { variablesProperty, type VariablesService } from './service'

/**
 * Keeps each note's `variables` frontmatter (and `variables exact`, `saved-values.ts`) in step with its
 * text: after a note is saved, the value of every variable at the end of the note is written to the
 * frontmatter, and anything else in it (variables added or changed by hand) is removed. The text is the
 * only source. Notes without assignments or saved variables are never touched.
 *
 * → KEY: a value still being worked out (a maths job's, `math/jobs.ts`) is an error, so its stored
 *   entries stay as they were (`nextVariables`). The note is remembered and saved again when the
 *   answers it waits for arrive (`refresh.ts`), until none of its values is pending. One that gave up
 *   is saved again only when it is tried again.
 */
const quietPeriodMs = 3000

export function registerFrontmatterSync(plugin: OxidianPlugin, service: VariablesService) {
	const pending = new Map<string, () => void>()
	/** Notes last saved while some of their values were still being worked out. */
	const awaiting = new Set<string>()

	const sync = async (file: TFile, data: string, cache: CachedMetadata | null) => {
		awaiting.delete(file.path)
		const settings = plugin.settings.data.variables
		if (!settings.enabled || !settings.saveToFrontmatter) return

		const existing = getProperty(cache?.frontmatter, variablesProperty)
		const existingExact = getProperty(cache?.frontmatter, exactVariablesProperty)
		const noteScan = service.scan(data, file.path)
		// Values the note's text can't express itself, such as a spreadsheet's named cells.
		const provided = service.providedValues(file, data)
		const nothingSaved = !isPlainObject(existing) && !isPlainObject(existingExact)
		if (noteScan.assignments.length === 0 && noteScan.equations.length === 0 && !noteScan.sheets?.length && !provided.size && nothingSaved) return

		const evaluation = service.evaluate(noteScan, file.path)
		const finalValues = provided.size ? new Map([...evaluation.finalValues, ...provided]) : evaluation.finalValues
		if ([...finalValues.values()].some(pendingJob)) awaiting.add(file.path)
		const next = nextVariables({ variables: existing, exact: existingExact }, finalValues)
		if (!next) return

		// One write for both, so no reader ever sees a new `variables` beside an old `variables exact`.
		await plugin.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			if (next.variables) writeMap(frontmatter, variablesProperty, next.variables)
			if (next.exact) writeMap(frontmatter, exactVariablesProperty, next.exact, variablesProperty)
		})
	}

	/** Reads a note as saved and syncs it; a failure is reported, as nothing else would show it. */
	const syncSaved = (file: TFile) =>
		plugin.app.vault
			.cachedRead(file)
			.then((text) => sync(file, text, plugin.app.metadataCache.getFileCache(file)))
			.catch((error: unknown) => console.error(`[Oxidian] Could not save variables of ${file.path}`, error))

	plugin.registerEvent(
		plugin.app.metadataCache.on('changed', (file) => {
			if (file.extension !== 'md') return
			// Wait until the note has been quiet for a while (Obsidian saves about 2 s after typing stops),
			// so values aren't written on every autosave mid-typing, and each write is one YAOS sync.
			let run = pending.get(file.path)
			if (!run) {
				const path = file.path
				run = debounce(
					() => {
						pending.delete(path)
						void syncSaved(file)
					},
					quietPeriodMs,
					true
				)
				pending.set(path, run)
			}
			run()
		})
	)

	// Answers arrived: save the notes that were waiting for them (every waiting note after a full refresh).
	plugin.register(
		service.refresh.onRefreshed((_scope, paths) => {
			for (const path of [...awaiting]) {
				if (paths && !paths.has(path)) continue
				const file = plugin.app.vault.getFileByPath(path)
				if (file) void syncSaved(file)
				else awaiting.delete(path)
			}
		})
	)

	/** Saves one note's variables now, without waiting for it to go quiet (`save-again.ts`). */
	return (file: TFile): Promise<void> => plugin.app.vault.cachedRead(file).then((text) => sync(file, text, plugin.app.metadataCache.getFileCache(file)))
}

/**
 * Writes one of the saved maps into a note's frontmatter, under the note's own spelling of its name; an empty map
 * removes it.
 * @param after - a property the map goes right after when it is new (`variables exact` after `variables`), so
 *   the two stay together in source mode; it goes last when that property is missing
 */
function writeMap(frontmatter: Record<string, unknown>, property: string, map: Record<string, unknown>, after?: string) {
	const key = keyInNote(frontmatter, property)
	if (Object.keys(map).length === 0) {
		delete frontmatter[key]
		return
	}
	const anchor = after === undefined ? undefined : keyInNote(frontmatter, after)
	if (key in frontmatter || anchor === undefined || !(anchor in frontmatter)) {
		frontmatter[key] = map
		return
	}
	// Obsidian writes the keys in the object's order, so the object is rebuilt in place with the new key slotted in.
	const entries = Object.entries(frontmatter)
	for (const existing of Object.keys(frontmatter)) delete frontmatter[existing]
	for (const [existing, value] of entries) {
		frontmatter[existing] = value
		if (existing === anchor) frontmatter[key] = map
	}
}
