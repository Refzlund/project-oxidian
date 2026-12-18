/*
	──────────────────────────────
	   A view's chosen Properties
	──────────────────────────────
	The properties picked in a view's Properties menu (Bases' `order`; a table's columns) are shown on an
	event's pop-up (the plugin's EventPreview.svelte) and its page in the app, one "name: value" row each.
	Shared by both, so they word a value the same way.

	→ A property the pop-up already shows is left out: any property in the entry's calendar lists (its start,
	  end, title, repeat, location, reminders, colour…), and the note's name (`file.name`, `file.basename`),
	  which the title stands for. So a view whose Properties were never touched (Obsidian's default is just
	  `file.name`) adds no rows.
	→ A note property is read from the note itself, anything else through Bases; the phone has no Bases, so
	  there a formula is the server's answer (`answeredValue`; nothing from a server before 0.1.36) and the
	  path answers the file properties it says (`fileValue`).
	→ Names are Bases' (its `getDisplayName`): the base's own name for the property when it has one
	  (`properties: { note.Side: { displayName: Side of family } }`), else Obsidian 1.15.1's English name for a
	  file property, else the id without its prefix.
*/

import { listOf, prop } from '../event'
import { FIELDS, type PropertyNames } from '../property-names'
import { notePropertyOf } from './pattern'
import { propertyId } from './view-sort'

/** One property a view's Properties menu picked, as the pop-up names it. */
export interface ChosenProperty {
	/** Its Bases id (`note.Nationality`, `file.folder`, `formula.age`). */
	id: string
	/** Its name as Bases shows it (`getDisplayName`). */
	label: string
}

/** One row of an event's pop-up for a chosen property; only properties with a value get one. */
export interface PropertyRow {
	id: string
	label: string
	/** The value as text: a list's items joined with commas, a link as the text it shows. */
	value: string
}

/** The note's name, which the pop-up's title stands for: never a row. */
const TITLE_IDS: readonly string[] = ['file.name', 'file.basename']

/** The order Obsidian uses for a view without `order` (app.js: just `file.name`). */
const DEFAULT_ORDER: readonly string[] = ['file.name']

/** Obsidian 1.15.1's names for the file properties (app.js `Bre`, English i18n `labelFileProp…`). */
const FILE_NAMES: Record<string, string> = {
	'file.file': 'file',
	'file.name': 'file name',
	'file.basename': 'file base name',
	'file.fullname': 'file full name',
	'file.path': 'file path',
	'file.folder': 'folder',
	'file.ext': 'file extension',
	'file.ctime': 'created time',
	'file.mtime': 'modified time',
	'file.size': 'file size',
	'file.links': 'file links',
	'file.backlinks': 'file backlinks',
	'file.embeds': 'file embeds',
	'file.tags': 'file tags'
}

/**
 * @description A property's name as Bases shows it: the base's own name for it, else Obsidian's.
 * @param id - the property's Bases id
 * @param displayNames - the base's own names, by id (`displayNamesOf`)
 * @example displayNameOf('note.Side of Family', {}) // 'Side of Family'
 */
export function displayNameOf(id: string, displayNames: Readonly<Record<string, string>> = {}): string {
	const own = displayNames[id]
	if (own) return own
	if (Object.hasOwn(FILE_NAMES, id)) return FILE_NAMES[id]
	const dot = id.indexOf('.')
	const prefix = dot < 0 ? '' : id.slice(0, dot)
	return prefix === 'note' || prefix === 'formula' || prefix === 'file' ? id.slice(dot + 1) : id
}

/**
 * @description The base's own names for its properties: each `properties.<id>.displayName` of the `.base` file.
 * @param base - the `.base` file as parsed from YAML (the server's JSON of it)
 */
export function displayNamesOf(base: unknown): Record<string, string> {
	const properties = base && typeof base === 'object' ? (base as { properties?: unknown }).properties : undefined
	if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return {}
	const out: Record<string, string> = {}
	for (const [id, config] of Object.entries(properties as Record<string, unknown>)) {
		const name = config && typeof config === 'object' ? (config as { displayName?: unknown }).displayName : undefined
		if (typeof name === 'string' && name.trim()) out[propertyId(id)] = name
	}
	return out
}

/**
 * @description A view's chosen properties from its saved `order:` list, as Obsidian reads it (just `file.name`
 * when the view has none), each with its name.
 * @param order - the view's `order` option
 * @param displayNames - the base's own names, by id
 */
export function readChosenProperties(order: unknown, displayNames: Readonly<Record<string, string>> = {}): ChosenProperty[] {
	const ids = Array.isArray(order) ? order.filter((id): id is string => typeof id === 'string' && !!id).map(propertyId) : DEFAULT_ORDER
	return ids.map((id) => ({ id, label: displayNameOf(id, displayNames) }))
}

/** `[[Note|Shown]]` → `Shown`, `[[Note]]` → `Note`; any other text as it is. */
const linkText = (text: string): string => text.replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, shown?: string) => shown || target)

/** A note property's value as one line of text; empty for none. A true/false reads Yes/No, as a checkbox would. */
function valueText(value: unknown): string {
	if (typeof value === 'boolean') return value ? 'Yes' : 'No'
	return listOf(value).map(linkText).join(', ')
}

/**
 * @description The rows an entry's pop-up shows for its view's chosen properties, in the chosen order: each that
 * has a value and that the pop-up doesn't show already (see the section note).
 * @param chosen - the view's chosen properties (`readChosenProperties`)
 * @param properties - the note's properties as written
 * @param throughBases - Bases' text for a file property or formula, or null for none
 * @param names - the lists the entry was read with: their properties are shown already
 */
export function propertyRows(chosen: readonly ChosenProperty[], properties: Record<string, unknown>, throughBases: (id: string) => string | null, names: PropertyNames): PropertyRow[] {
	const shown = new Set(FIELDS.flatMap((field) => names[field].map((name) => name.toLowerCase())))
	const rows: PropertyRow[] = []
	for (const { id, label } of chosen) {
		if (TITLE_IDS.includes(id)) continue
		const isNote = !/^(?:file|formula)\./i.test(id)
		const name = isNote ? (notePropertyOf(id) ?? id) : null
		if (name && shown.has(name.toLowerCase())) continue
		const through = isNote ? null : throughBases(id)
		const value = name ? valueText(prop(properties, name)) : through && through !== 'null' ? through.trim() : ''
		if (!value) continue
		rows.push({ id, label, value })
	}
	return rows
}
