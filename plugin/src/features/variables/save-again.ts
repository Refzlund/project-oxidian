import { Notice, type App, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { confirmChoice, type ConfirmChoice } from '../../shared/confirm-choice'
import { getProperty, isPlainObject } from '../../shared/frontmatter'
import { whileWorking } from '../../shared/held-work'
import { hasSheetFlag } from '../sheets/format'
import type { SaveOptions } from './frontmatter'
import { variablesProperty } from './service'

/** What **Save variables again** needs from the plugin; a test passes stand-ins. */
export interface SaveAgainHost {
	app: App
	/** Saves one note's variables now (`registerFrontmatterSync`'s result), with the options it is given. */
	saveNow: (file: TFile, options: SaveOptions) => Promise<void>
	/**
	 * Whether Spreadsheets is on and loaded. A spreadsheet note's variables are its named cells, which only
	 * Spreadsheets works out; saved without it, they would all be removed.
	 */
	sheetsActive: () => boolean
	/** Asks before going ahead; `confirmChoice` outside tests. */
	confirm?: (app: App, choice: ConfirmChoice) => Promise<boolean>
}

/** What a run of **Save variables again** did, for its notice (and for tests). */
export interface SaveAgainOutcome {
	/** Notes it would save: those with a `variables` map, less the spreadsheet notes it skips. */
	found: number
	/** Notes saved again; zero when the person said no or there was nothing to save. */
	saved: number
	/** Notes whose save threw (each is logged). */
	failed: number
	/** Spreadsheet notes left as they are because Spreadsheets is off. */
	skippedSheets: number
}

/**
 * The **Save variables again** command: saves the variables of every note that has saved some, as if each
 * had just been edited, and replaces what an older version saved (`5 km` kept as text, `TODAY()` as its
 * serial), which an ordinary save leaves alone for as long as the value is the same (`older-saves.ts`). That
 * is safe from devices rewriting each other: this version never saves on a change to the saved variables alone
 * (`sync.ts`), and keeps the older text another device writes back.
 */
export function registerSaveAgain(plugin: OxidianPlugin, host: SaveAgainHost) {
	plugin.addCommand({
		id: 'save-variables-again',
		name: 'Save variables again',
		checkCallback: (checking) => {
			const settings = plugin.settings.data.variables
			if (!settings.enabled || !settings.saveToFrontmatter) return false
			if (!checking) void saveVariablesAgain(host).then(showOutcome)
			return true
		}
	})
}

/**
 * Asks, then saves every note with a `variables` map, one at a time. Spreadsheet notes are left out while
 * Spreadsheets is off, and the question says so.
 * @returns what was done; nothing is saved when the person says no
 */
export async function saveVariablesAgain(host: SaveAgainHost): Promise<SaveAgainOutcome> {
	const { metadataCache, vault } = host.app
	const sheetsActive = host.sheetsActive()
	const withVariables = vault.getMarkdownFiles().filter((file) => isPlainObject(getProperty(metadataCache.getFileCache(file)?.frontmatter, variablesProperty)))
	const notes = sheetsActive ? withVariables : withVariables.filter((file) => !hasSheetFlag(metadataCache.getFileCache(file)?.frontmatter))
	const skippedSheets = withVariables.length - notes.length
	const nothing: SaveAgainOutcome = { found: notes.length, saved: 0, failed: 0, skippedSheets }
	if (notes.length === 0) return nothing

	const skipped = skippedSheets ? ` ${countOf(skippedSheets, 'spreadsheet note')} ${skippedSheets === 1 ? 'is left as it is' : 'are left as they are'} while Spreadsheets is off.` : ''
	const ok = await (host.confirm ?? confirmChoice)(host.app, {
		title: 'Save variables again?',
		message: `The variables of ${countOf(notes.length, 'note')} are worked out and saved again, which may change their properties.${skipped}`,
		confirm: 'Save'
	})
	if (!ok) return nothing

	let failed = 0
	const save = async () => {
		for (const file of notes) {
			// One note failing (deleted meanwhile, unreadable) mustn't stop the rest; each is reported.
			await host.saveNow(file, { upgradeOlderSaves: true }).catch((error: unknown) => {
				failed++
				console.error(`[Oxidian] Could not save variables of ${file.path}`, error)
			})
		}
	}
	await whileWorking('variables being saved again', save)
	return { found: notes.length, saved: notes.length - failed, failed, skippedSheets }
}

/** `1 note`, `3 notes`. */
const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

/** Tells the person what a run did; a run they cancelled says nothing. */
function showOutcome(outcome: SaveAgainOutcome) {
	const { found, saved, failed } = outcome
	if (found === 0) {
		new Notice('Oxidian: no note has saved variables.')
		return
	}
	if (saved === 0 && failed === 0) return
	const failures = failed ? `; ${countOf(failed, 'note')} could not be saved (see the console)` : ''
	new Notice(`Oxidian: saved the variables of ${countOf(saved, 'note')}${failures}.`)
}
