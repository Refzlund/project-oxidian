/*
	──────────────────────────────
	     The "Fill series…" dialog
	──────────────────────────────
	Excel's Home › Fill › Series: series in rows or columns, its type (linear, growth or dates by a unit),
	a step and an optional stop value, for the selected range (`fill.ts` `seriesDialog` fills it). The
	choices are read here (`readSeriesForm`, pure); `askSeries` is the dialog; `fillSeriesAsked` runs it on
	the selection.
*/

import { Modal, Setting, type App } from 'obsidian'
import { formatRange, type CellRange } from './address'
import { skippingFiltered } from './commands'
import { readLiteral } from './engine/input'
import { seriesDialog, type SeriesSettings } from './fill'
import type { DateUnit } from './fill-dates'
import type { SheetSession } from './session.svelte'
import { holdsWhileOpen } from '../../shared/held-work'

/** The dialog's fields as typed. */
export interface SeriesForm {
	along: 'down' | 'right'
	type: SeriesSettings['type']
	unit: DateUnit
	/** As typed: a number. */
	step: string
	/** As typed: a number, or for dates a date (`2026-12-31`); empty for none. */
	stop: string
}

/**
 * The settings the typed form means, or the reason it can't be filled: the step must be a number, and the
 * stop (when given) a number, or a date for the date type (read as a cell reads typed input).
 * @example readSeriesForm({ along: 'down', type: 'linear', unit: 'day', step: '2', stop: '10' })
 * // { along: 'down', type: 'linear', unit: 'day', step: 2, stop: 10 }
 */
export function readSeriesForm(form: SeriesForm): SeriesSettings | { error: string } {
	const step = readLiteral(form.step.trim()).value
	if (typeof step !== 'number') return { error: 'The step must be a number.' }
	const settings: SeriesSettings = { along: form.along, type: form.type, step }
	if (form.type === 'date') settings.unit = form.unit
	if (form.stop.trim()) {
		const stop = readLiteral(form.stop.trim())
		const isDate = stop.format?.kind === 'date' || stop.format?.kind === 'datetime'
		if (typeof stop.value !== 'number') return { error: form.type === 'date' ? 'The stop value must be a date.' : 'The stop value must be a number.' }
		if (form.type === 'date' && !isDate) return { error: 'The stop value must be a date (2026-12-31).' }
		settings.stop = stop.value
	}
	return settings
}

/**
 * Asks for the series settings for `range`.
 * @param dated - whether the range starts with a date (the type starts at Date)
 * @returns the settings, or null when cancelled
 */
export function askSeries(app: App, range: CellRange, dated: boolean): Promise<SeriesSettings | null> {
	return new Promise((resolve) => {
		const rows = range.end.row - range.start.row + 1
		const cols = range.end.col - range.start.col + 1
		const form: SeriesForm = { along: cols > rows ? 'right' : 'down', type: dated ? 'date' : 'linear', unit: 'day', step: '1', stop: '' }
		let chosen: SeriesSettings | null = null
		const modal = new Modal(app)
		modal.setTitle(`Fill series in ${formatRange(range)}`)
		const { contentEl } = modal

		new Setting(contentEl).setName('Series in').addDropdown((dropdown) =>
			dropdown
				.addOption('down', 'Columns')
				.addOption('right', 'Rows')
				.setValue(form.along)
				.onChange((value) => (form.along = value as SeriesForm['along']))
		)
		const unit = new Setting(contentEl).setName('Date unit').addDropdown((dropdown) =>
			dropdown
				.addOption('day', 'Day')
				.addOption('weekday', 'Weekday')
				.addOption('month', 'Month')
				.addOption('year', 'Year')
				.setValue(form.unit)
				.onChange((value) => (form.unit = value as DateUnit))
		)
		const showUnit = () => unit.settingEl.toggle(form.type === 'date')
		new Setting(contentEl)
			.setName('Type')
			.setDesc('Linear adds the step, growth multiplies by it, date moves by the date unit.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('linear', 'Linear')
					.addOption('growth', 'Growth')
					.addOption('date', 'Date')
					.setValue(form.type)
					.onChange((value) => {
						form.type = value as SeriesForm['type']
						showUnit()
					})
			)
		// (Placed after the type it belongs to.)
		contentEl.appendChild(unit.settingEl)
		showUnit()
		new Setting(contentEl).setName('Step').addText((text) => text.setValue(form.step).onChange((value) => (form.step = value)))
		new Setting(contentEl)
			.setName('Stop value')
			.setDesc('Optional: the series stops before passing it. With one cell selected, the series grows until it reaches it.')
			.addText((text) => text.setPlaceholder(dated ? '2026-12-31' : '100').onChange((value) => (form.stop = value)))
		const problem = contentEl.createDiv({ cls: 'mod-warning' })

		new Setting(contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton((button) =>
				button
					.setButtonText('Fill')
					.setCta()
					.onClick(() => {
						const read = readSeriesForm(form)
						if ('error' in read) {
							problem.setText(read.error)
							return
						}
						chosen = read
						modal.close()
					})
			)
		modal.onClose = () => resolve(chosen)
		holdsWhileOpen(modal, 'a series being set up')
		modal.open()
	})
}

/** "Fill series…" (menu and palette): asks for the settings, then fills the selection, skipping rows the filter hides. */
export async function fillSeriesAsked(session: SheetSession) {
	const ask = session.host.askSeries
	if (!ask) return
	const range = session.range
	const { sheetId } = session
	const seed = session.cellAt(range.start.row, range.start.col)?.input
	const kind = seed ? readLiteral(seed).format?.kind : undefined
	const settings = await ask(range, kind === 'date' || kind === 'datetime')
	if (!settings) return
	session.apply((s) => skippingFiltered(session, s, seriesDialog(s, sheetId, range, settings), [range]))
}
