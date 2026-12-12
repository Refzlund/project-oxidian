import { debounce, type CachedMetadata, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { getProperty, isPlainObject, keyInNote } from '../../shared/frontmatter'
import type { EvaluatedAssignment } from './evaluate'
import { pendingJob } from './expression'
import { nextVariables, type SaveOptions } from './frontmatter'
import { exactVariablesProperty } from './saved-values'
import { variablesProperty, type VariablesService } from './service'

/**
 * Keeps each note's `variables` frontmatter (and `variables exact`, `saved-values.ts`) in step with its
 * text: after a note is saved, the value of every variable at the end of the note is written to the
 * frontmatter, and anything else in it (variables added or changed by hand) is removed, at the note's next
 * real change. The text is the only source. Notes without assignments or saved variables are never touched.
 *
 * → KEY: a change to nothing but the note's own `variables` / `variables exact` is never saved over
 *   (`VariablesService.onNoteChanged`'s verdict): saving made it, here or on another device. Each device
 *   draws its own RAND and NOW, so saving again would write one device's value over the other's, back and
 *   forth for ever. So a hand edit to them stays until the note's next real edit, and the answers that
 *   arrive later are still saved (`onRefreshed`, below).
 *
 * → KEY: a value still being worked out (a maths job's, `math/jobs.ts`) is an error, so its stored
 *   entries stay as they were (`nextVariables`). The note is remembered and saved again when the
 *   answers it waits for arrive (`refresh.ts`), until none of its values is pending. One that gave up
 *   is saved again only when it is tried again.
 */
const quietPeriodMs = 3000

export function registerFrontmatterSync(plugin: OxidianPlugin, service: VariablesService) {
	const pending = new Map<string, () => void>()
	/**
	 * Notes last saved while some of their values were still being worked out, with the jobs those values
	 * wait for: a spreadsheet's named cells come from outside the note's evaluation, so only their keys say
	 * when to save again, not the notes a refresh reached.
	 */
	const awaiting = new Map<string, Set<string>>()

	const sync = async (file: TFile, data: string, cache: CachedMetadata | null, options: SaveOptions = {}) => {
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
		const waits = new Set<string>()
		for (const result of finalValues.values()) {
			const job = pendingJob(result)
			if (job) waits.add(job.key)
		}
		if (waits.size) awaiting.set(file.path, waits)
		const next = nextVariables({ variables: existing, exact: existingExact }, finalValues, options, writtenAs(evaluation.assignments, provided))
		if (!next) return

		// The change this write causes is only the saved variables: it mustn't draw RAND and NOW afresh.
		service.noteSeen(file.path, data, cache?.frontmatter)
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

	// (Through the service, not the metadata event: only it knows whether the change was saved variables alone.)
	plugin.register(
		service.onNoteChanged((file, savedOnly) => {
			if (savedOnly || file.extension !== 'md') return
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
		service.refresh.onRefreshed((scope) => {
			for (const [path, waits] of [...awaiting]) {
				if (!scope.all && ![...waits].some((key) => scope.keys.has(key))) continue
				const file = plugin.app.vault.getFileByPath(path)
				if (file) void syncSaved(file)
				else awaiting.delete(path)
			}
		})
	)

	/**
	 * Saves one note's variables now, without waiting for it to go quiet (`save-again.ts`).
	 * @param options - `upgradeOlderSaves` replaces what an older version saved too (`SaveOptions`)
	 */
	return (file: TFile, options: SaveOptions = {}): Promise<void> =>
		plugin.app.vault.cachedRead(file).then((text) => sync(file, text, plugin.app.metadataCache.getFileCache(file), options))
}

/**
 * Each variable's text as its last assignment writes it (`**$d = 2026-12-24 - 2026-12-01**` gives `d` its
 * expression), so saving can tell an older version's answer to the same text (`older-saves.ts`). One a provider
 * gives (a spreadsheet's named cell) has none: its value isn't the text's.
 */
function writtenAs(assignments: readonly EvaluatedAssignment[], provided: ReadonlyMap<string, unknown>): Map<string, string> {
	const written = new Map<string, string>()
	for (const assignment of assignments) written.set(assignment.name, assignment.expression)
	for (const name of provided.keys()) written.delete(name)
	return written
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
