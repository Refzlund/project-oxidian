/*
	──────────────────────────────
	  Moving off Calendar Bases
	──────────────────────────────
	Two commands:
	  → "Convert calendar properties" lists every note in `Calendar/` whose
	    `Start Date` / `End Date` become `Start` / `End`, converts them on request,
	    and offers one Undo for the whole run. OPTIONAL since the property lists:
	    listing `Start Date` under Start (Settings → Calendar → Property names)
	    reads the notes as they are, and the modal says so;
	  → "Set up calendar base" adds the filter and the three Oxidian views to
	    `Calendar/Calendar.base`, keeping its other views and keys (YAML comments
	    in the file are not kept: it is written back from its parsed form).
*/

import { Modal, normalizePath, Notice, parseYaml, stringifyYaml, TFile, type App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { propertyNames } from '@oxidian/calendar'
import { reportFailure } from '../editor/apply'
import { undoNotice } from '../editor/history'
import { readCalendarsNote } from '../editor/calendars-io'
import { CONVERT_FOLDER, planNote, renameKeys, setUpBase, type NoteConversion } from './plan'

/** The calendar base this vault uses. */
const BASE_PATH = 'Calendar/Calendar.base'

/** Every note in `Calendar/` with something to convert. */
function conversions(app: App): { file: TFile; plan: NoteConversion }[] {
	const out: { file: TFile; plan: NoteConversion }[] = []
	for (const file of app.vault.getMarkdownFiles()) {
		if (!file.path.toLowerCase().startsWith(`${CONVERT_FOLDER.toLowerCase()}/`)) continue
		const plan = planNote(file.path, app.metadataCache.getFileCache(file)?.frontmatter)
		if (plan) out.push({ file, plan })
	}
	return out.sort((a, b) => a.file.path.localeCompare(b.file.path))
}

/** A value as the list shows it. */
const shown = (value: unknown) => (value === null || value === undefined ? '(empty)' : Array.isArray(value) ? value.join(', ') : String(value))

/** Lists the changes; Convert makes them. */
class ConvertModal extends Modal {
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly items: { file: TFile; plan: NoteConversion }[]
	) {
		super(plugin.app)
	}

	onOpen() {
		this.setTitle('Convert calendar properties')
		const convertible = this.items.filter((i) => i.plan.renames.length)
		this.contentEl.createEl('p', {
			text: `These notes in ${CONVERT_FOLDER}/ use Calendar Bases' Start Date and End Date. Converting renames them to Start and End.`
		})
		this.contentEl.createEl('p', {
			text: 'This is optional: instead, list Start Date under Start (and End Date under End) in Settings → Project Oxidian → Calendar → Property names, and the calendar reads these notes as they are.',
			cls: 'setting-item-description'
		})
		const list = this.contentEl.createDiv()
		list.style.maxHeight = '50vh'
		list.style.overflowY = 'auto'
		for (const { file, plan } of this.items) {
			const item = list.createDiv()
			item.style.marginBottom = '8px'
			item.createDiv({ text: file.path, cls: 'setting-item-name' })
			for (const r of plan.renames) item.createDiv({ text: `${r.from} → ${r.to}: ${shown(r.value)}`, cls: 'setting-item-description' })
			for (const s of plan.skipped) item.createDiv({ text: `Left as it is: ${s}`, cls: 'setting-item-description mod-warning' })
		}
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close())
		const convert = buttons.createEl('button', { text: `Convert ${convertible.length} ${convertible.length === 1 ? 'note' : 'notes'}`, cls: 'mod-cta' })
		convert.disabled = !convertible.length
		convert.addEventListener('click', () => {
			this.close()
			void convertNotes(this.plugin, convertible)
		})
	}

	onClose() {
		this.contentEl.empty()
	}
}

/** Renames the properties note by note, then offers one Undo for the run. */
async function convertNotes(plugin: OxidianPlugin, items: { file: TFile; plan: NoteConversion }[]) {
	const { app } = plugin
	const done: { file: TFile; renames: { from: string; to: string }[] }[] = []
	await reportFailure('convert the calendar properties', async () => {
		for (const { file, plan } of items) {
			let renamed: { from: string; to: string }[] = []
			await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				renamed = renameKeys(frontmatter, plan.renames)
			})
			if (renamed.length) done.push({ file, renames: renamed })
		}
	})
	// → NOTE: no Obsidian type is given to Start and End. Whether a Date & time property can hold a date alone
	//   (an all-day `2026-12-24`) without being marked invalid or rewritten to `T00:00` is an open spike; until it
	//   answers, the type is left to the person, since a wrong guess would turn all-day events into midnight ones.
	if (!done.length) {
		new Notice('Nothing was converted.')
		return
	}
	undoNotice(`Converted ${done.length} ${done.length === 1 ? 'note' : 'notes'}.`, async () => {
		for (const { file, renames } of done) {
			if (!app.vault.getFileByPath(file.path)) continue
			await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				renameKeys(
					frontmatter,
					renames.map(({ from, to }) => ({ from: to, to: from }))
				)
			})
		}
	})
}

/** Writes the base with the filter and the three views; Undo writes back what was there. */
async function setUpCalendarBase(app: App) {
	const path = normalizePath(BASE_PATH)
	const existing = app.vault.getFileByPath(path)
	const before = existing ? await app.vault.read(existing) : null
	let parsed: unknown = null
	try {
		parsed = before ? parseYaml(before) : null
	} catch (error) {
		// REPORT: a base that isn't YAML is left alone rather than overwritten.
		new Notice(`${path} could not be read as YAML, so it was left as it is: ${error instanceof Error ? error.message : String(error)}`)
		return
	}
	// The filter keeps notes with any name in the vault's Start list, not only `Start`.
	const { base, changes } = setUpBase(parsed, propertyNames(readCalendarsNote(app).propertyNames).start)
	if (!changes.length) {
		new Notice(`${path} already has the calendar filter and views.`)
		return
	}
	const text = stringifyYaml(base)
	const written = await reportFailure('set up the calendar base', async () => {
		if (existing) await app.vault.modify(existing, text)
		else {
			if (!app.vault.getFolderByPath('Calendar')) await app.vault.createFolder('Calendar')
			await app.vault.create(path, text)
		}
		return true
	})
	if (!written) return
	undoNotice(`Set up ${path}: ${changes.join('; ')}.`, async () => {
		const file = app.vault.getFileByPath(path)
		if (!file) return
		if (before === null) await app.fileManager.trashFile(file)
		else await app.vault.modify(file, before)
	})
}

/** Registers the two commands. */
export function registerCalendarMigration(plugin: OxidianPlugin): void {
	plugin.addCommand({
		id: 'convert-calendar-properties',
		name: 'Convert calendar properties',
		callback: () => {
			const items = conversions(plugin.app)
			if (!items.length) new Notice(`No note in ${CONVERT_FOLDER}/ uses Start Date or End Date.`)
			else new ConvertModal(plugin, items).open()
		}
	})
	plugin.addCommand({
		id: 'set-up-calendar-base',
		name: 'Set up calendar base',
		callback: () => void setUpCalendarBase(plugin.app)
	})
}
