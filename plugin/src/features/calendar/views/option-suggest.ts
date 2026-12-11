/*
	Property-name suggestions in a calendar view's settings (the "Properties" group of list options).

	Bases draws those options itself and offers a list option no suggestions, so this finds the inputs when
	focus enters one and puts Obsidian's own kind of suggestions under it (shared/property-suggest.ts).

	→ GOTCHA: Bases builds a group's rows only when it is opened, and rebuilds them each time, so the
	  inputs can't be found when the options are declared: focus is the first moment one exists.
	→ An input is recognised by its place, not by any id Bases gives it (it gives none): a row of an
	  options group titled "Properties" whose rows are exactly the calendar's fields. A table's or another
	  plugin's options never match that.
*/

import { PROP } from '@oxidian/calendar'
import type { Plugin } from 'obsidian'
import { forMultiSelect } from '../../../shared/property-suggest'
import { VIEW_FIELDS } from './options'

/** The row labels of the calendar's Properties group, as Bases shows them. */
const LABELS = new Set<string>(VIEW_FIELDS.map((field) => PROP[field]))

/** The inputs already given suggestions; Bases makes new ones whenever it redraws. */
const given = new WeakSet<HTMLElement>()

/**
 * @description True when `input` is one of the calendar's Properties list inputs.
 * @param input - the element that got focus
 */
export function isCalendarPropertyInput(input: HTMLElement): boolean {
	if (!input.classList.contains('multi-select-input')) return false
	const container = input.closest('.input-group-container')
	const header = container?.querySelector('.input-group-header-text')?.textContent?.trim()
	if (!container || header !== 'Properties') return false
	const labels = [...container.querySelectorAll('.input-row-label')].map((l) => l.textContent?.trim() ?? '')
	return labels.length === LABELS.size && labels.every((l) => LABELS.has(l))
}

/**
 * @description Gives every calendar Properties input suggestions of the vault's property names, in the main
 * window and in every window opened later. The listeners go with the plugin.
 */
export function suggestPropertyNamesInViewOptions(plugin: Plugin): void {
	const onFocus = (event: FocusEvent) => {
		const input = event.target
		if (!(input instanceof HTMLDivElement) || given.has(input) || !isCalendarPropertyInput(input)) return
		given.add(input)
		forMultiSelect(plugin.app, input)
	}
	plugin.registerDomEvent(document, 'focusin', onFocus)
	plugin.registerEvent(plugin.app.workspace.on('window-open', (win) => plugin.registerDomEvent(win.doc, 'focusin', onFocus)))
}
