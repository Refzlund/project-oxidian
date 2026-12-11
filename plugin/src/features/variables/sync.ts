import { debounce, type CachedMetadata, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { getProperty, isPlainObject } from '../../shared/frontmatter'
import { nextVariables } from './frontmatter'
import { variablesProperty, type VariablesService } from './service'

/**
 * Keeps each note's `variables` frontmatter in step with its text: after a note is saved,
 * the value of every variable at the end of the note is written to the frontmatter, and anything
 * else in it (variables added or changed by hand) is removed. The text is the only source.
 * Notes without assignments or a `variables` property are never touched.
 */
const quietPeriodMs = 3000

export function registerFrontmatterSync(plugin: OxidianPlugin, service: VariablesService) {
	const pending = new Map<string, () => void>()

	const sync = async (file: TFile, data: string, cache: CachedMetadata | null) => {
		const settings = plugin.settings.data.variables
		if (!settings.enabled || !settings.saveToFrontmatter) return

		const existing = getProperty(cache?.frontmatter, variablesProperty)
		const noteScan = service.scan(data, file.path)
		// Values the note's text can't express itself, such as a spreadsheet's named cells.
		const provided = service.providedValues(file, data)
		if (noteScan.assignments.length === 0 && noteScan.equations.length === 0 && !noteScan.sheets?.length && !provided.size && !isPlainObject(existing)) return

		const evaluation = service.evaluate(noteScan, file.path)
		const finalValues = provided.size ? new Map([...evaluation.finalValues, ...provided]) : evaluation.finalValues
		const next = nextVariables(existing, finalValues)
		if (!next) return

		await plugin.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const key = Object.keys(frontmatter).find((k) => k.toLowerCase() === variablesProperty) ?? variablesProperty
			if (Object.keys(next).length === 0) delete frontmatter[key]
			else frontmatter[key] = next
		})
	}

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
						plugin.app.vault
							.cachedRead(file)
							.then((text) => sync(file, text, plugin.app.metadataCache.getFileCache(file)))
							.catch((error: unknown) => console.error(`[Oxidian] Could not save variables of ${path}`, error))
					},
					quietPeriodMs,
					true
				)
				pending.set(path, run)
			}
			run()
		})
	)
}
