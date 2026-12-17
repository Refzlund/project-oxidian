/*
	──────────────────────────────
	  Old calendar views → Calendar
	──────────────────────────────
	Until 2026-12-17 a base had three calendar view types (Month, Week and day, Schedule). They are now
	one, Calendar, that switches between the layouts. Each `.base` file still holding an old type is
	rewritten once: the view becomes a Calendar that opens on the layout it was (`mode:`), keeping its
	name and every other option. Edited as text, line by line, so the rest of the file stays as written.

	→ Only `.base` files are rewritten. A ```base block inside a note with an old type shows Bases'
	  unknown-view message until its `type:` line is changed by hand.
*/

import type { Plugin, TAbstractFile, TFile } from 'obsidian'

/** The old view types, and the layout each now opens on. */
export const LEGACY_VIEW_TYPES = {
	'oxidian-calendar-month': 'month',
	'oxidian-calendar-week': 'week',
	'oxidian-calendar-schedule': 'schedule'
} as const

/** A `type:` line holding an old type: its indent (with any list dash), and the type. */
const TYPE_LINE = /^(\s*(?:-\s+)?)type:\s*["']?(oxidian-calendar-(?:month|week|schedule))["']?\s*$/

/**
 * @description The base file's text with every old calendar view turned into a Calendar view.
 * → A view that already has `mode:` keeps it (a second key would make the whole base unreadable: Obsidian
 *   refuses duplicate keys). An old week view showing one day (`days: 1`) opens on the Day layout.
 * @param text - the `.base` file
 * @param newType - the Calendar view's type
 * @returns the new text, or null when there was nothing to change
 */
export function migrateViewTypes(text: string, newType: string): string | null {
	const eol = text.includes('\r\n') ? '\r\n' : '\n'
	const lines = text.split(/\r?\n/)
	let changed = false
	const out: string[] = []
	lines.forEach((line, i) => {
		const match = TYPE_LINE.exec(line)
		if (!match) {
			out.push(line)
			return
		}
		const [, lead, type] = match
		changed = true
		out.push(`${lead}type: ${newType}`)
		// The view's other keys line up under `type`, after the list dash.
		const keys = siblingKeys(lines, i, lead.length)
		if (keys.has('mode')) return
		const was = LEGACY_VIEW_TYPES[type as keyof typeof LEGACY_VIEW_TYPES]
		const mode = was === 'week' && /^["']?1["']?$/.test(keys.get('days') ?? '') ? 'day' : was
		out.push(`${' '.repeat(lead.length)}mode: ${mode}`)
	})
	return changed ? out.join(eol) : null
}

/**
 * @description The keys of the YAML mapping the line at `at` belongs to, and their values as written: the
 * lines around it whose key starts at column `column`, up to the list item's dash before it and the first
 * line less indented after it.
 * @param lines - the file's lines
 * @param at - the `type:` line
 * @param column - the column the mapping's keys start at
 */
function siblingKeys(lines: readonly string[], at: number, column: number): Map<string, string> {
	const keys = new Map<string, string>()
	const read = (line: string) => {
		const m = /^(\s*(?:-\s+)?)([^\s:#][^:]*):\s*(.*)$/.exec(line)
		if (m && m[1].length === column) keys.set(m[2].trim(), m[3].trim())
	}
	const indent = (line: string) => line.length - line.trimStart().length
	const skip = (line: string) => !line.trim() || line.trimStart().startsWith('#')
	const isItem = (line: string) => /^\s*-\s/.test(line)
	// Back to the item's dash (whose line holds the item's first key), unless `type` is on it.
	if (!isItem(lines[at])) {
		for (let i = at - 1; i >= 0; i--) {
			if (skip(lines[i])) continue
			read(lines[i])
			if (indent(lines[i]) < column) break
		}
	}
	// On to the next item or anything less indented.
	for (let i = at + 1; i < lines.length; i++) {
		if (skip(lines[i])) continue
		if (indent(lines[i]) < column) break
		read(lines[i])
	}
	return keys
}

/**
 * @description Rewrites every `.base` file holding an old view type now, and any that arrives or
 * changes later (a synced file from a device with an older Oxidian).
 * @param plugin - the plugin; the watch ends with it
 * @param newType - the Calendar view's type
 */
export function migrateLegacyViews(plugin: Plugin, newType: string): void {
	const { app } = plugin
	const isBase = (file: TAbstractFile): file is TFile => 'extension' in file && (file as TFile).extension === 'base'
	const migrate = async (file: TFile) => {
		const text = await app.vault.cachedRead(file)
		if (!text.includes('oxidian-calendar-')) return
		// `process` re-reads the file, so an edit between the read above and the write is kept.
		await app.vault.process(file, (current) => migrateViewTypes(current, newType) ?? current)
	}
	const run = (file: TAbstractFile) => {
		if (!isBase(file)) return
		// REPORT at this boundary: one file failing leaves the others, and the user sees Bases' own message for it.
		migrate(file).catch((error) => console.error(`Oxidian calendar: could not update the calendar views in ${file.path}`, error))
	}
	app.workspace.onLayoutReady(() => {
		for (const file of app.vault.getFiles()) run(file)
		plugin.registerEvent(app.vault.on('create', run))
		plugin.registerEvent(app.vault.on('modify', run))
	})
}
