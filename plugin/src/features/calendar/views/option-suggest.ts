/*
	Suggestions in a calendar view's settings: property names in the "Properties" group of list options,
	and every calendar view in the vault under "Bring in calendars".

	Bases draws those options itself and offers a list option no suggestions, so this finds the inputs when
	focus enters one and puts Obsidian's own kind of suggestions under it (shared/property-suggest.ts).

	→ GOTCHA: Bases draws the option inputs itself, after the options are declared, and draws them again
	  when the settings open again, so the inputs are found when focus enters one.
	→ An input is recognised by its place, not by any id Bases gives it (it gives none): a row of an
	  options group titled "Properties" whose rows are exactly the calendar's fields. A table's or another
	  plugin's options never match that.
*/

import { includeText, PROP, VIEW_FIELDS, type Include } from '@oxidian/calendar'
import { AbstractInputSuggest, type App, type Plugin } from 'obsidian'
import { baseCatalog } from './base-catalog'
import { forMultiSelect } from '../../../shared/property-suggest'
import { BRING_IN_GROUP, BRING_IN_LABEL } from './options'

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
		if (!(input instanceof HTMLElement) || given.has(input)) return
		if (input instanceof HTMLDivElement && isCalendarPropertyInput(input)) {
			given.add(input)
			forMultiSelect(plugin.app, input)
			return
		}
		if (input instanceof HTMLDivElement && isBringInInput(input)) {
			given.add(input)
			const suggest = new CalendarSuggest(plugin.app, input)
			// Attached inside this `focusin`, it missed the `focus` that opens the list: open it now.
			suggest.showNow()
		}
	}
	plugin.registerDomEvent(document, 'focusin', onFocus)
	plugin.registerEvent(plugin.app.workspace.on('window-open', (win) => plugin.registerDomEvent(win.doc, 'focusin', onFocus)))
}

/** The label a Bases option row shows, trimmed. */
const labelOf = (row: Element | null) => row?.querySelector('.input-row-label')?.textContent?.trim() ?? ''

/**
 * @description True when `input` is the list input of a calendar's "Bring in calendars" group. Recognised
 * by place, as the Properties inputs are: a multi-select in the row labelled Calendars of a group titled
 * "Bring in calendars".
 */
export function isBringInInput(input: HTMLElement): boolean {
	if (!input.classList.contains('multi-select-input')) return false
	const header = input.closest('.input-group-container')?.querySelector('.input-group-header-text')?.textContent?.trim()
	return header === BRING_IN_GROUP && labelOf(input.closest('.input-row')) === BRING_IN_LABEL
}

/**
 * @description The calendars to suggest for what was typed: those whose view or base names start with it
 * first, then those containing it, capitals ignored; never one already listed.
 * @param all - every calendar view in the vault (`BaseCatalog.all`)
 * @param query - what was typed
 * @param chosen - the list's items as text (`includeText`)
 */
export function matchCalendars(all: readonly Include[], query: string, chosen: readonly string[] = []): Include[] {
	const q = query.trim().toLowerCase()
	const open = all.filter((c) => !chosen.includes(includeText(c)))
	if (!q) return open
	const words = (c: Include) => [c.view, c.base.split('/').at(-1) ?? c.base, c.base].map((w) => w.toLowerCase())
	const starts = open.filter((c) => words(c).some((w) => w.startsWith(q)))
	return [...starts, ...open.filter((c) => !starts.includes(c) && words(c).some((w) => w.includes(q)))]
}

/** Suggests every calendar view in the vault under the "Bring in calendars" list. */
class CalendarSuggest extends AbstractInputSuggest<Include> {
	constructor(
		app: App,
		private readonly input: HTMLDivElement
	) {
		super(app, input)
		this.limit = 50
	}

	/** The list's items so far, as the multi-select shows them. */
	#chosen(): string[] {
		return [...(this.input.parentElement?.querySelectorAll('.multi-select-pill-content') ?? [])].map((p) => p.textContent?.trim() ?? '')
	}

	protected getSuggestions(query: string): Include[] {
		return matchCalendars(baseCatalog()?.all() ?? [], query, this.#chosen())
	}

	renderSuggestion(calendar: Include, el: HTMLElement): void {
		el.createDiv({ cls: 'suggestion-title', text: calendar.view })
		el.createDiv({ cls: 'suggestion-note', text: calendar.base.replace(/\.base$/i, '') })
	}

	/**
	 * Shows the list for what the field holds, as focusing it would: Obsidian's own focus handler
	 * (`onInputFocus`, internal). Not an `input` event, which Bases would take as an edit and save.
	 */
	showNow(): void {
		;(this as unknown as { onInputFocus?: () => void }).onInputFocus?.()
	}

	selectSuggestion(calendar: Include): void {
		// As `forMultiSelect` does: type the item, close the list (its `input` event opened it again), then
		// press Enter, which turns the text into a pill.
		this.input.focus()
		this.input.textContent = includeText(calendar)
		this.input.dispatchEvent(new InputEvent('input', { bubbles: true }))
		this.close()
		this.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
	}
}
