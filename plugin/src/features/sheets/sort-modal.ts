import { Modal, Setting, type App } from 'obsidian'
import { columnName, formatRange, type CellRange } from './address'
import type { SortKey } from './sort'
import { holdsWhileOpen } from '../../shared/held-work'

/** What "Sort range…" asks: the columns to sort by, in order, and whether the first row is a header. */
export interface SortChoice {
	keys: SortKey[]
	header: boolean
}

/**
 * "Sort range…" (Sheets' advanced range sorting): whether the range has a header row, and one or more
 * columns to sort by, each A → Z or Z → A, the first deciding first.
 * @param header - whether the first row looks like a header (the toggle's first state)
 * @param names - a column's header text, for the column choices (`B: Amount`)
 * @returns the choice, or null when cancelled
 */
export function askSort(app: App, range: CellRange, header: boolean, names: (col: number) => string): Promise<SortChoice | null> {
	return new Promise((resolve) => {
		const columns: { value: string; label: string }[] = []
		for (let col = range.start.col; col <= range.end.col; col++) {
			const name = names(col)
			columns.push({ value: String(col), label: `Column ${columnName(col)}${name ? `: ${name}` : ''}` })
		}
		const choice: SortChoice = { keys: [{ col: range.start.col }], header }
		let chosen: SortChoice | null = null
		const modal = new Modal(app)
		modal.setTitle(`Sort range ${formatRange(range)}`)
		const keysEl = modal.contentEl.createDiv()

		const draw = () => {
			keysEl.empty()
			new Setting(keysEl).setName('Data has a header row').setDesc('The first row stays on top and names the columns.').addToggle((toggle) =>
				toggle.setValue(choice.header).onChange((value) => {
					choice.header = value
				})
			)
			choice.keys.forEach((key, i) => {
				const setting = new Setting(keysEl).setName(i === 0 ? 'Sort by' : 'Then by')
				setting.addDropdown((dropdown) => {
					for (const column of columns) dropdown.addOption(column.value, column.label)
					dropdown.setValue(String(key.col)).onChange((value) => (key.col = Number(value)))
				})
				setting.addDropdown((dropdown) =>
					dropdown
						.addOption('asc', 'A → Z')
						.addOption('desc', 'Z → A')
						.setValue(key.descending ? 'desc' : 'asc')
						.onChange((value) => (key.descending = value === 'desc'))
				)
				if (i > 0) {
					setting.addExtraButton((button) =>
						button
							.setIcon('lucide-x')
							.setTooltip('Remove this sort column')
							.onClick(() => {
								choice.keys.splice(i, 1)
								draw()
							})
					)
				}
			})
			if (choice.keys.length < columns.length) {
				new Setting(keysEl).addButton((button) =>
					button.setButtonText('Add another sort column').onClick(() => {
						const used = new Set(choice.keys.map((k) => k.col))
						const next = columns.map((c) => Number(c.value)).find((col) => !used.has(col)) ?? range.start.col
						choice.keys.push({ col: next })
						draw()
					})
				)
			}
		}
		draw()

		new Setting(modal.contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton((button) =>
				button
					.setButtonText('Sort')
					.setCta()
					.onClick(() => {
						chosen = { keys: choice.keys.map((k) => ({ ...k })), header: choice.header }
						modal.close()
					})
			)
		modal.onClose = () => resolve(chosen)
		holdsWhileOpen(modal, 'a sort being set up')
		modal.open()
	})
}
