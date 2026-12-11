import { Notice, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { confirmChoice } from '../../shared/confirm-choice'
import { getProperty, isPlainObject } from '../../shared/frontmatter'
import { variablesProperty } from './service'

/**
 * The **Save variables again** command: saves the variables of every note that has saved some, as if each
 * had just been edited. A note saved by an older version (`5 km` kept as text, no `variables exact`) only
 * gets the new form when it is next saved; this upgrades them all at once, after asking.
 * @param saveNow - saves one note's variables (`registerFrontmatterSync`'s result)
 */
export function registerSaveAgain(plugin: OxidianPlugin, saveNow: (file: TFile) => Promise<void>) {
	plugin.addCommand({
		id: 'save-variables-again',
		name: 'Save variables again',
		checkCallback: (checking) => {
			const settings = plugin.settings.data.variables
			if (!settings.enabled || !settings.saveToFrontmatter) return false
			if (!checking) void saveAgain(plugin, saveNow)
			return true
		}
	})
}

/** Asks, then saves every note with a `variables` map, one at a time. */
async function saveAgain(plugin: OxidianPlugin, saveNow: (file: TFile) => Promise<void>) {
	const { metadataCache, vault } = plugin.app
	const notes = vault.getMarkdownFiles().filter((file) => isPlainObject(getProperty(metadataCache.getFileCache(file)?.frontmatter, variablesProperty)))
	if (notes.length === 0) {
		new Notice('Oxidian: no note has saved variables.')
		return
	}

	const count = notes.length === 1 ? '1 note' : `${notes.length} notes`
	const ok = await confirmChoice(plugin.app, {
		title: 'Save variables again?',
		message: `The variables of ${count} are worked out and saved again, which may change their properties.`,
		confirm: 'Save'
	})
	if (!ok) return

	let failed = 0
	for (const file of notes) {
		// One note failing (deleted meanwhile, unreadable) mustn't stop the rest; each is reported.
		await saveNow(file).catch((error: unknown) => {
			failed++
			console.error(`[Oxidian] Could not save variables of ${file.path}`, error)
		})
	}
	new Notice(failed ? `Oxidian: saved the variables of ${count}; ${failed} could not be saved (see the console).` : `Oxidian: saved the variables of ${count}.`)
}
