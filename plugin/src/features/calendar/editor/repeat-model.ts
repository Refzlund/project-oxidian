/*
	──────────────────────────────
	    The repeat list's model
	──────────────────────────────
	What the Repeat list offers for an event starting on a given day, and the
	Custom… builder's fields ↔ the engine's `Rule`. No Obsidian here, so it is
	tested on its own.

	→ KEY: every text this file hands out comes from the engine's `formatRule`, so
	  the editors can only ever write what `parseRule` reads back.
*/

import { daysInMonth, formatRule, ordinalWord, parseRule, parts, weekday, WEEKDAYS, type Day, type Frequency, type Rule } from '@oxidian/calendar'

/** One entry in the Repeat list: the words shown, and the `Repeat` text it writes ('' = doesn't repeat). */
export interface RepeatChoice {
	label: string
	value: string
}

/** The value of the Repeat list's "Custom…" entry (never written to a note). */
export const CUSTOM = '\u0000custom'

/**
 * @description The ready-made entries of the Repeat list, as Samsung and Google offer them.
 * @param start - the event's first day: the weekly and monthly entries name its weekday and day of the month
 * @returns "Don't repeat" first; every other `value` is a canonical `Repeat` text
 */
export function repeatPresets(start: Day): RepeatChoice[] {
	const day = weekday(start)
	const { d } = parts(start)
	return [
		{ label: "Don't repeat", value: '' },
		{ label: 'Every day', value: formatRule({ freq: 'day', interval: 1 }) },
		{ label: `Every week on ${WEEKDAYS[day - 1]}`, value: formatRule({ freq: 'week', interval: 1, weekdays: [day] }) },
		{ label: 'Every weekday (Mon to Fri)', value: formatRule({ freq: 'day', interval: 1, workdays: true }) },
		{ label: `Every month on the ${ordinalWord(d)}`, value: formatRule({ freq: 'month', interval: 1, monthDay: d }) },
		{ label: 'Every year', value: formatRule({ freq: 'year', interval: 1 }) }
	]
}

/**
 * @description The Repeat list for an event: the presets, plus the event's own rule when it is none of them
 * (shown as written, so opening an event never changes its rule).
 * @param start - the event's first day
 * @param current - the `Repeat` text the event has now ('' for none)
 */
export function repeatChoices(start: Day, current: string): RepeatChoice[] {
	const presets = repeatPresets(start)
	const text = current.trim()
	if (!text || presets.some((p) => sameRule(p.value, text))) return presets
	return [...presets, { label: text, value: text }]
}

/** The list entry a `Repeat` text selects: the preset meaning the same rule, else the text itself. */
export function choiceFor(start: Day, current: string): string {
	const text = current.trim()
	return repeatPresets(start).find((p) => sameRule(p.value, text))?.value ?? text
}

/** True when two `Repeat` texts mean the same rule (or are both empty). */
function sameRule(a: string, b: string): boolean {
	if (!a.trim() || !b.trim()) return !a.trim() && !b.trim()
	const ra = parseRule(a)
	const rb = parseRule(b)
	return ra !== null && rb !== null && formatRule(ra) === formatRule(rb)
}

/**
 * @description Keeps a preset choice in step with the start day: "Every week on Wed" picked for a Wednesday
 * becomes "Every week on Thu" when the event moves to a Thursday. Any other rule is left alone, since the
 * person chose it on purpose.
 * @param repeat - the `Repeat` text in the form now
 * @param oldStart - the start day it was chosen for
 * @param newStart - the start day now
 * @returns the text to keep in the form
 */
export function followStart(repeat: string, oldStart: Day, newStart: Day): string {
	if (!repeat.trim() || oldStart === newStart) return repeat
	const before = repeatPresets(oldStart)
	const at = before.findIndex((p) => p.value && sameRule(p.value, repeat))
	return at > 0 ? repeatPresets(newStart)[at].value : repeat
}

/** How a monthly custom rule picks its day. */
export type MonthMode = 'day' | 'nth' | 'lastDay' | 'lastWeekday'

/** The Custom… builder's fields. Every combination turns into a valid rule. */
export interface RepeatModel {
	/** Every `interval` units (1–999). */
	interval: number
	freq: Frequency
	/** Weekly: ISO weekdays (1 = Monday). Empty means the start's weekday. */
	weekdays: number[]
	/** Monthly: which day of the month. */
	monthMode: MonthMode
	/** Daily: Monday to Friday only (written "Every weekday"; the interval is then 1). */
	workdays: boolean
}

/**
 * @description The builder's fields for a rule, defaulting to "every week on the start's weekday" when there is none.
 * @param rule - the event's rule, or null
 * @param start - the event's first day
 */
export function modelFromRule(rule: Rule | null, start: Day): RepeatModel {
	const model: RepeatModel = { interval: 1, freq: 'week', weekdays: [weekday(start)], monthMode: 'day', workdays: false }
	if (!rule) return model
	model.interval = rule.interval
	model.freq = rule.freq
	model.workdays = !!rule.workdays
	model.weekdays = rule.weekdays?.length ? [...rule.weekdays] : [weekday(start)]
	if (rule.monthDay === -1) model.monthMode = 'lastDay'
	else if (rule.nth) model.monthMode = rule.nth.n === -1 ? 'lastWeekday' : 'nth'
	return model
}

/**
 * @description The rule the builder's fields describe, taking the day details from the start day
 * (a monthly "2nd Tuesday" is the start's own position in its month).
 * @param model - the builder's fields
 * @param start - the event's first day
 */
export function ruleFromModel(model: RepeatModel, start: Day): Rule {
	const interval = Math.min(999, Math.max(1, Math.round(model.interval) || 1))
	if (model.freq === 'day') return model.workdays ? { freq: 'day', interval: 1, workdays: true } : { freq: 'day', interval }
	if (model.freq === 'week') {
		const weekdays = [...new Set(model.weekdays)].filter((w) => w >= 1 && w <= 7).sort((a, b) => a - b)
		return { freq: 'week', interval, weekdays: weekdays.length ? weekdays : [weekday(start)] }
	}
	if (model.freq === 'month') {
		const { y, m, d } = parts(start)
		if (model.monthMode === 'lastDay') return { freq: 'month', interval, monthDay: -1 }
		if (model.monthMode === 'nth') return { freq: 'month', interval, nth: { n: Math.min(5, Math.ceil(d / 7)), weekday: weekday(start) } }
		if (model.monthMode === 'lastWeekday') return { freq: 'month', interval, nth: { n: -1, weekday: weekday(start) } }
		// "On the 31st" in a 30-day month: the engine skips months without that day, as Google does.
		return { freq: 'month', interval, monthDay: Math.min(d, daysInMonth(y, m)) }
	}
	return { freq: 'year', interval }
}

/** The monthly options' words for an event starting on `start` ("on the 15th", "on the 3rd Tuesday", …). */
export function monthModeLabels(start: Day): Record<MonthMode, string> {
	const { d } = parts(start)
	const name = WEEKDAYS[weekday(start) - 1]
	const nth = Math.min(5, Math.ceil(d / 7))
	return {
		day: `On the ${ordinalWord(d)}`,
		nth: `On the ${ordinalWord(nth)} ${name}`,
		lastDay: 'On the last day',
		lastWeekday: `On the last ${name}`
	}
}
