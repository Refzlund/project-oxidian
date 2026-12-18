/*
	──────────────────────────────
	        View options
	──────────────────────────────
	The options each calendar view offers in the Bases view menu, saved in the `.base` file. How they
	are read back is shared with the companion app, in @oxidian/calendar: views/view-options.ts (the
	keys, `readOptions`, `viewNames`) and views/includes.ts (the "Bring in calendars" list). Defaults
	apply when the file doesn't say.

	→ KEY: the option KEYS are what the `.base` file stores; renaming one forgets every saved choice.
	→ Which events a view shows is its base's filter; nothing here hides events. "Colour by" picks a
	  property (Obsidian's own property picker: a note property, `file.folder`, a formula); each of its
	  values gets a steady colour. Unset, the vault's Settings → Calendar → Colour by applies.
	→ The Properties group overrides the vault's property lists (Settings → Calendar → Property names)
	  for this view: one list per field, empty = the vault's. The view reads its notes AND writes its
	  edits with the result. Calendar Bases' own `startDate`/`endDate` keys (`note.start date`) count as
	  the Start and End lists when those are empty, so a base set up for that plugin keeps working.
	→ "Repeat every entry" and "Stop at" repeat every entry of the view (the engine's views/pattern.ts);
	  "Bring in calendars" shows other bases' calendar views' entries beside this view's own
	  (include.ts), one list item per calendar, written `path/to/Base.base#View`.
*/

import { MODES, OPTION, PROP, VIEW_FIELDS } from '@oxidian/calendar'

/** One Bases option, as far as this file builds them (mirrors Obsidian's `BasesOptions`). */
export type LeafSpec =
	| { type: 'dropdown'; key: string; displayName: string; default: string; options: Record<string, string> }
	| { type: 'toggle'; key: string; displayName: string; default: boolean }
	| { type: 'slider'; key: string; displayName: string; default: number; min: number; max: number; step: number }
	| { type: 'multitext'; key: string; displayName: string; default: string[] }
	| { type: 'property'; key: string; displayName: string; placeholder: string }

/** An option or a collapsible group of them (mirrors Obsidian's `BasesAllOptions`). */
export type OptionSpec = LeafSpec | { type: 'group'; displayName: string; items: LeafSpec[] }

/**
 * @description The options a calendar view offers: every layout's, as one view switches between them.
 */
export function optionSpecs(): OptionSpec[] {
	const out: OptionSpec[] = []
	out.push({ type: 'dropdown', key: OPTION.mode, displayName: 'Opens on', default: 'month', options: Object.fromEntries(MODES.map((m) => [m.mode, m.name])) })
	out.push({ type: 'dropdown', key: OPTION.weekStart, displayName: 'Week starts on', default: 'monday', options: { monday: 'Monday', sunday: 'Sunday', saturday: 'Saturday' } })
	out.push({ type: 'toggle', key: OPTION.weekNumbers, displayName: 'Show week numbers', default: true })
	out.push({ type: 'dropdown', key: OPTION.days, displayName: 'Days in the week layout', default: 'auto', options: { auto: 'Fit the width', '3': '3 days', '5': 'Working week (5 days)', '7': 'Week (7 days)' } })
	out.push({ type: 'slider', key: OPTION.firstHour, displayName: 'First hour shown', default: 7, min: 0, max: 23, step: 1 })
	out.push({ type: 'toggle', key: OPTION.weekHeadings, displayName: 'Week headings in the schedule', default: false })
	out.push({ type: 'dropdown', key: OPTION.clock, displayName: 'Clock', default: 'auto', options: { auto: 'As in Settings → Calendar', '24': '24-hour', '12': '12-hour' } })
	out.push({ type: 'property', key: OPTION.colorBy, displayName: 'Colour by', placeholder: 'As in Settings → Calendar' })
	out.push({
		type: 'group',
		displayName: 'Properties',
		items: VIEW_FIELDS.map((field) => ({ type: 'multitext' as const, key: `${OPTION.propertiesPrefix}${field}`, displayName: PROP[field], default: [] }))
	})
	out.push({
		type: 'group',
		displayName: 'Repeat every entry',
		items: [
			{ type: 'dropdown', key: OPTION.repeatAll, displayName: 'Repeat', default: '', options: REPEAT_ALL },
			{ type: 'property', key: OPTION.repeatUntil, displayName: 'Stop at', placeholder: 'Never' }
		]
	})
	out.push({
		type: 'group',
		displayName: BRING_IN_GROUP,
		items: [{ type: 'multitext', key: OPTION.bringIn, displayName: BRING_IN_LABEL, default: [] }]
	})
	return out
}

/**
 * The "Repeat every entry" choices. The saved value IS the rule in words, so a hand-edited base can hold
 * any rule `Repeat` understands ("Every 2 years").
 */
const REPEAT_ALL: Record<string, string> = { '': "Don't", 'Every year': 'Every year', 'Every month': 'Every month', 'Every week': 'Every week', 'Every day': 'Every day' }

/** The "Bring in calendars" group's title and its list's label, which option-suggest.ts finds it by. */
export const BRING_IN_GROUP = 'Bring in calendars'
export const BRING_IN_LABEL = 'Calendars'

/**
 * @description The days the week view shows when the base doesn't say: one on a phone held upright,
 * three on a narrow pane, otherwise the whole week.
 * @param width - the view's width in pixels
 */
export function daysForWidth(width: number): 1 | 3 | 7 {
	if (width > 0 && width < 380) return 1
	if (width > 0 && width < 700) return 3
	return 7
}
