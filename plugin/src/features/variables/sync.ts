import { debounce, type CachedMetadata, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { getProperty, isPlainObject } from '../../shared/frontmatter'
import { pendingJob } from './expression'
import { nextVariables } from './frontmatter'
import { variablesProperty, type VariablesService } from './service'

/**
 * Keeps each note's `variables` frontmatter in step with its text: after a note is saved,
 * the value of every variable at the end of the note is written to the frontmatter, and anything
 * else in it (variables added or changed by hand) is removed. The text is the only source.
 * Notes without assignments or a `variables` property are never touched.
 *
 * → KEY: a value still being worked out (a maths job's, `math/jobs.ts`) is an error, so its stored
 *   value stays as it was (`nextVariables`). The note is remembered and saved again after each
 *   refresh (`refresh.ts`, which runs when a job's answer arrives) until none of its values is pending.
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
		const noteScan = service.scan(data, file.path)
		// Values the note's text can't express itself, such as a spreadsheet's named cells.
		const provided = service.providedValues(file, data)
		if (noteScan.assignments.length === 0 && noteScan.equations.length === 0 && !noteScan.sheets?.length && !provided.size && !isPlainObject(existing)) return

		const evaluation = service.evaluate(noteScan, file.path)
		const finalValues = provided.size ? new Map([...evaluation.finalValues, ...provided]) : evaluation.finalValues
		if ([...finalValues.values()].some(pendingJob)) awaiting.add(file.path)
		const next = nextVariables(existing, finalValues)
		if (!next) return

		await plugin.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const key = Object.keys(frontmatter).find((k) => k.toLowerCase() === variablesProperty) ?? variablesProperty
			if (Object.keys(next).length === 0) delete frontmatter[key]
			else frontmatter[key] = next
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

	// Values were refreshed, maybe because answers arrived: save the notes that were waiting for them.
	plugin.register(
		service.refresh.onRefreshed(() => {
			for (const path of [...awaiting]) {
				const file = plugin.app.vault.getFileByPath(path)
				if (file) void syncSaved(file)
				else awaiting.delete(path)
			}
		})
	)
}
