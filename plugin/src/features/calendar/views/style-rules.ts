/*
	──────────────────────────────
	        Style rules
	──────────────────────────────
	A calendar view's "Style" (its own toolbar button, beside Filter): rules that dress up the entries
	they match. Each rule has conditions, built like a filter ("Nationality is Danish"; none for every
	entry), and what it does: icons and text put before the title (a 🇩🇰 flag), and the entry's colour.
	Saved in the view, in the `.base` file (`entryStyles`); a calendar brought in elsewhere keeps its
	styling. Pure, so it is tested on its own.

	→ Every matching rule applies, in order: their icons and texts add up (two nationalities, two flags),
	  and the last colour given wins. A note's own `Color` still wins over any rule.
	→ Values are compared as text, capitals ignored; a list matches when any item does, and a
	  `[[link]]` is compared by its target (`[[Denmark]]` is "Denmark").
*/

import { listOf, prop } from '@oxidian/calendar'
import { notePropertyOf } from './pattern'

/** The comparisons a condition can make, as the Style panel words them. */
export const OPERATORS = ['is', 'is not', 'contains', 'does not contain', 'is empty', 'is not empty'] as const

/** One comparison. */
export type Operator = (typeof OPERATORS)[number]

/** One condition of a rule. */
export interface Condition {
	/** The property compared, as Bases names it: `note.Nationality`, `file.name`, `formula.age`. */
	property: string
	operator: Operator
	/** What it is compared with; unused by "is empty" and "is not empty". */
	value: string
}

/** One style rule, as saved in the view. */
export interface StyleRule {
	/** Whether every condition must hold, or any one. */
	match: 'all' | 'any'
	/** None: the rule applies to every entry. */
	conditions: Condition[]
	/** Icons put before the title: emojis (a flag) or Obsidian icon ids, in order. */
	icons: string[]
	/** Text put before the title (after the icons); empty for none. */
	prefix: string
	/** The entry's colour, as CSS (`#c8102e`); empty to leave it. */
	color: string
}

/** What the matching rules do to one entry, added up. */
export interface EntryStyle {
	icons: string[]
	prefix: string
	/** Null when no matching rule gives one. */
	color: string | null
}

/** A rule as a new one starts: no conditions (every entry), nothing done yet. */
export const newRule = (): StyleRule => ({ match: 'all', conditions: [], icons: [], prefix: '', color: '' })

/** A condition as a new one starts. */
export const newCondition = (): Condition => ({ property: '', operator: 'is', value: '' })

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')

/**
 * @description The rules saved in a view, read leniently: anything not a rule is dropped, and missing
 * parts take their defaults, so a hand-edited `.base` file can't break the view.
 * @param saved - the view's `entryStyles` option
 */
export function readRules(saved: unknown): StyleRule[] {
	if (!Array.isArray(saved)) return []
	const rules: StyleRule[] = []
	for (const item of saved) {
		if (!item || typeof item !== 'object') continue
		const raw = item as Record<string, unknown>
		rules.push({
			...readMatch(raw),
			icons: (Array.isArray(raw.icons) ? raw.icons : []).map(text).filter(Boolean),
			prefix: text(raw.prefix),
			color: text(raw.color).trim()
		})
	}
	return rules
}

/** The rules a set of conditions makes up (a style's, a reminder rule's). */
export interface Matching {
	/** Whether every condition must hold, or any one. */
	match: 'all' | 'any'
	/** None: every entry. */
	conditions: Condition[]
}

/**
 * @description A saved rule's `match` and `conditions`, read leniently (see `readRules`).
 * @param raw - one saved rule
 */
export function readMatch(raw: Record<string, unknown>): Matching {
	const conditions = (Array.isArray(raw.conditions) ? raw.conditions : [])
		.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
		.map((c) => ({
			property: text(c.property).trim(),
			operator: (OPERATORS as readonly string[]).includes(text(c.operator)) ? (text(c.operator) as Operator) : 'is',
			value: text(c.value)
		}))
	return { match: raw.match === 'any' ? 'any' : 'all', conditions }
}

/** A value as compared: trimmed, capitals ignored, a link by its target. */
const comparable = (value: string): string =>
	value
		.trim()
		.replace(/^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/, '$1')
		.toLowerCase()

/**
 * @description Whether one condition holds for an entry.
 * @param read - the entry's values of a property, as text (a list gives each item; empty for none)
 */
export function holds(condition: Condition, read: (property: string) => string[]): boolean {
	// A condition still being written (no property chosen yet) holds for nothing.
	if (!condition.property) return false
	const values = read(condition.property).map(comparable).filter(Boolean)
	const wanted = comparable(condition.value)
	switch (condition.operator) {
		case 'is empty':
			return values.length === 0
		case 'is not empty':
			return values.length > 0
		case 'is':
			return values.includes(wanted)
		case 'is not':
			return !values.includes(wanted)
		case 'contains':
			return values.some((v) => v.includes(wanted))
		case 'does not contain':
			return !values.some((v) => v.includes(wanted))
	}
}

/**
 * @description A note's values of a property a condition compares, as text: a note property (`note.X`,
 * or a bare name) from the note's own frontmatter, each list item on its own; anything else
 * (`file.name`, a formula) through Bases, as one text.
 * @param frontmatter - the note's properties as written
 * @param id - the property, as Bases names it
 * @param throughBases - Bases' text for a file property or formula, or null for none
 */
export function valuesOf(frontmatter: Record<string, unknown>, id: string, throughBases: (id: string) => string | null): string[] {
	if (!/^(?:file|formula)\./i.test(id)) return listOf(prop(frontmatter, notePropertyOf(id) ?? id))
	const text = throughBases(id)
	return text && text !== 'null' ? [text] : []
}

/** Whether a rule applies to an entry: no conditions means every entry. */
export function applies(rule: Matching, read: (property: string) => string[]): boolean {
	if (!rule.conditions.length) return true
	return rule.match === 'any' ? rule.conditions.some((c) => holds(c, read)) : rule.conditions.every((c) => holds(c, read))
}

/**
 * @description What the rules do to one entry, added up in order (see the section note); null when no
 * rule does anything to it.
 * @param read - the entry's values of a property, as text
 */
export function styleFor(rules: readonly StyleRule[], read: (property: string) => string[]): EntryStyle | null {
	const style: EntryStyle = { icons: [], prefix: '', color: null }
	for (const rule of rules) {
		if (!applies(rule, read)) continue
		style.icons.push(...rule.icons)
		if (rule.prefix) style.prefix += rule.prefix
		if (rule.color) style.color = rule.color
	}
	return style.icons.length || style.prefix || style.color ? style : null
}
