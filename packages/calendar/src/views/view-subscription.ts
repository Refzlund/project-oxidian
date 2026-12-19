/*
	──────────────────────────────
	  A view as a subscription
	──────────────────────────────
	What the companion app asks the server for to show one calendar view of a base: the notes the base
	and the view let through, with the properties `viewEntries` reads. The server runs the filter; the
	app then reads the notes with view-entries.ts, as the plugin does with Bases' results.

	→ The app adds the rest of its subscription itself: `file.ext == "md"`, its date window (left out
	  when the view repeats every entry: birthdays start decades ago), its zone.
	→ A formula the view reads (its Sort, rules, Colour by or chosen Properties) is asked for as `formula.X`
	  and listed in `formulas`: a server that knows the base (0.1.36+, the subscription's `base`) answers it
	  in each note's properties, where `viewEntries` reads it (`answeredValue`); the app warns when the
	  answer has none. A property only Obsidian can answer (`file.mtime`) is listed in `unsupported`, so the
	  app can say what it can't apply. The chosen Properties (shown on an event's page) are asked for too,
	  but one of them the phone can't read just isn't shown: nothing to warn about.
	→ A view with a Limit is asked for without the date window: Obsidian limits ALL its results, so the
	  phone needs all of them to keep the same ones (view-sort.ts `limitResults`).
*/

import { coordinatesOf, FIELDS } from '../property-names'
import type { CalendarSettings } from '../calendars'
import type { Include } from './includes'
import { notePropertyOf } from './pattern'
import { isFormulaId, PATH_FILE_PROPERTIES, readViewSetup } from './view-entries'
import { optionReader, readOptions } from './view-options'
import { CALENDAR_TYPES, viewIn } from './view-types'
import type { PropertyNames } from '../property-names'

/** One calendar view as a subscription; see the section note. */
export interface ViewSubscription {
	/** The view's name in its base (the first view's, when asked for by an empty name). */
	view: string
	/** The base's `filters` and the view's own, in that order, each left out when absent: `{ and: [] }` lets every note through. */
	filter: { and: unknown[] }
	/** The view's property lists, which its entries are read and written with. */
	names: PropertyNames
	/**
	 * The note properties to ask for, each once (capitals ignored): every name of every field's list (a
	 * location name with its coordinates), then the "Stop at" property, the properties its Style and
	 * reminder rules compare, the property coloured by, its Sort's properties, and its chosen Properties; a
	 * formula as its id (`formula.age`).
	 */
	props: string[]
	/** The base's formulas the view reads, as ids (`formula.age`), each also in `props`; see the section note. */
	formulas: string[]
	/**
	 * Of `props`, those asked for only because the view's chosen Properties show them (nothing else reads them): the
	 * least needed, so the app asks for them last when the server's 50 properties can't hold all (SubSpecs.kt).
	 */
	shown: string[]
	/** Properties the view's rules, Colour by or Sort use that the server's answer and the path can't (`file.mtime`). */
	unsupported: string[]
	/** Whether the view repeats every entry ("Repeat every entry"). */
	repeatsAll: boolean
	/** The view's Limit; null for none. With one, the app leaves out its date window (see the section note). */
	limit: number | null
	/** The calendars it brings in, in its list's order (resolve each with `resolveBase`). */
	bringIn: Include[]
}

/**
 * @description What to subscribe to for one calendar view of a base.
 * @param base - the `.base` file as parsed from YAML (the server's JSON of it)
 * @param viewName - the view's name; empty for the base's first view
 * @param settings - the Calendars note: the vault's property lists, and its Colour by (used where the view has none)
 * @param calendarTypes - the calendar views' type ids
 * @returns null when the base has no such view, or it isn't a calendar view
 * @example viewSubscription(familyBase, 'Birthdays', settings)
 *   // { view: 'Birthdays', filter: { and: [familyBase.filters, view.filters] }, props: ['Date of Birth', …, 'Date of Passing', 'Nationality'], repeatsAll: true, … }
 */
export function viewSubscription(base: unknown, viewName: string, settings: Pick<CalendarSettings, 'propertyNames' | 'colorBy'>, calendarTypes: readonly string[] = CALENDAR_TYPES): ViewSubscription | null {
	const view = viewIn(base, viewName)
	if (!view || !calendarTypes.includes(view.type as string)) return null
	const setup = readViewSetup(view, settings)
	const options = readOptions(optionReader(view), settings, false)

	const filters = (base as { filters?: unknown }).filters
	const filter = { and: [filters, view.filters].filter((part) => part !== undefined && part !== null) }

	const props: string[] = []
	const formulas: string[] = []
	const unsupported: string[] = []
	const add = (name: string) => {
		if (name && !props.some((p) => p.toLowerCase() === name.toLowerCase())) props.push(name)
	}
	const addFormula = (id: string) => {
		add(id)
		if (!formulas.includes(id)) formulas.push(id)
	}
	// A property id as a rule, the Sort or Colour by names it: a note property and a formula are asked for; a
	// file property the path says needs nothing; anything else can't be answered.
	const addId = (id: string) => {
		const note = notePropertyOf(id)
		if (note) add(note)
		else if (isFormulaId(id)) addFormula(id)
		else if (!PATH_FILE_PROPERTIES.includes(id.toLowerCase()) && !unsupported.includes(id)) unsupported.push(id)
	}
	for (const field of FIELDS) {
		for (const name of setup.names[field]) {
			add(name)
			if (field === 'location') add(coordinatesOf(name))
		}
	}
	// "Stop at" names a note property or nothing: a file property or formula there stops nothing (pattern.ts).
	const until = setup.pattern?.until ? notePropertyOf(setup.pattern.until) : null
	if (until) add(until)
	for (const rule of [...setup.styles, ...setup.reminderRules]) for (const condition of rule.conditions) if (condition.property) addId(condition.property)
	// Colour by reads only a `note.` id from the note; anything else goes through Bases (viewColorValue),
	// where the server's answer gives a formula, the path the file properties it says, and nothing the rest.
	if (setup.colorBy && /^note\./i.test(setup.colorBy)) add(setup.colorBy.slice(5))
	else if (setup.colorBy && isFormulaId(setup.colorBy)) addFormula(setup.colorBy)
	else if (setup.colorBy && !PATH_FILE_PROPERTIES.includes(setup.colorBy.toLowerCase())) unsupported.push(setup.colorBy)
	else if (!setup.colorBy && settings.colorBy) add(settings.colorBy)
	for (const key of setup.sort ?? []) addId(key.property)
	const shown: string[] = []
	for (const { id } of setup.chosenProperties ?? []) {
		const name = notePropertyOf(id) ?? (isFormulaId(id) ? id : null)
		if (!name || props.some((p) => p.toLowerCase() === name.toLowerCase())) continue
		shown.push(name)
		if (isFormulaId(name)) addFormula(name)
		else add(name)
	}

	return {
		view: typeof view.name === 'string' ? view.name : '',
		filter,
		names: setup.names,
		props,
		formulas,
		shown,
		unsupported,
		repeatsAll: setup.pattern !== null,
		limit: setup.limit ?? null,
		bringIn: options.includes
	}
}
