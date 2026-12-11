/*
	The editor's Repeat list, as Samsung and Google offer it, worked out from the event's first
	day: "Every week on Wednesday", "Every month on the 2nd Wednesday", … Each choice's value is
	the engine's canonical text (`formatRule`), which is what the note stores.
*/

import { daysInMonth, formatRule, parseRule, parts, WEEKDAYS, weekday, type Day, type Rule } from '@oxidian/calendar'

/** One choice in the Repeat list. */
export interface RepeatChoice {
	label: string
	/** The `Repeat` text, or null for "Don't repeat". */
	value: string | null
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th']

/** Which `n`th weekday of its month `day` is (1–5), and whether it's the last one. */
export function nthWeekdayOf(day: Day): { n: number; last: boolean; weekday: number } {
	const p = parts(day)
	return { n: Math.ceil(p.d / 7), last: p.d + 7 > daysInMonth(p.y, p.m), weekday: weekday(day) }
}

/**
 * @description The Repeat list for an event starting on `day`.
 * @returns choices in the order shown; `Custom…` is added by the editor
 */
export function repeatChoices(day: Day): RepeatChoice[] {
	const wd = weekday(day)
	const name = WEEKDAYS[wd - 1]
	const nth = nthWeekdayOf(day)
	const p = parts(day)
	const out: RepeatChoice[] = [
		{ label: 'Don’t repeat', value: null },
		{ label: 'Every day', value: 'Every day' },
		{ label: `Every week on ${name}`, value: formatRule({ freq: 'week', interval: 1, weekdays: [wd] }) },
		{ label: 'Every weekday (Mon–Fri)', value: 'Every weekday' }
	]
	if (nth.n <= 4) out.push({ label: `Every month on the ${ORDINALS[nth.n - 1]} ${name}`, value: formatRule({ freq: 'month', interval: 1, nth: { n: nth.n, weekday: wd } }) })
	if (nth.last) out.push({ label: `Every month on the last ${name}`, value: formatRule({ freq: 'month', interval: 1, nth: { n: -1, weekday: wd } }) })
	out.push({ label: `Every month on the ${formatRule({ freq: 'month', interval: 1, monthDay: p.d }).slice('Every month on the '.length)}`, value: formatRule({ freq: 'month', interval: 1, monthDay: p.d }) })
	out.push({ label: 'Every year', value: 'Every year' })
	return out
}

/** The custom repeat form's fields. */
export interface CustomRepeat {
	interval: number
	freq: Rule['freq']
	/** ISO weekdays, for weekly rules. */
	weekdays: number[]
	/** For monthly rules: on the start's day number, its nth weekday, or the last day. */
	monthMode: 'day' | 'nth' | 'lastDay'
}

/** The custom form filled from a rule (or defaults from the start day). */
export function customFrom(text: string | null, day: Day): CustomRepeat {
	const rule = text ? parseRule(text) : null
	if (!rule) return { interval: 1, freq: 'week', weekdays: [weekday(day)], monthMode: 'day' }
	if (rule.workdays) return { interval: 1, freq: 'week', weekdays: [1, 2, 3, 4, 5], monthMode: 'day' }
	return {
		interval: rule.interval,
		freq: rule.freq,
		weekdays: rule.weekdays?.length ? [...rule.weekdays] : [weekday(day)],
		monthMode: rule.monthDay === -1 ? 'lastDay' : rule.nth ? 'nth' : 'day'
	}
}

/**
 * @description The `Repeat` text the custom form describes.
 * @param day - the event's first day (the monthly modes are counted from it)
 */
export function customRule(form: CustomRepeat, day: Day): string {
	const interval = Math.max(1, Math.min(999, Math.round(form.interval) || 1))
	const rule: Rule = { freq: form.freq, interval }
	if (form.freq === 'week') {
		const days = [...new Set(form.weekdays)].sort((a, b) => a - b)
		if (interval === 1 && days.join() === '1,2,3,4,5') return 'Every weekday'
		rule.weekdays = days.length ? days : [weekday(day)]
	}
	if (form.freq === 'month') {
		if (form.monthMode === 'lastDay') rule.monthDay = -1
		else if (form.monthMode === 'nth') {
			const nth = nthWeekdayOf(day)
			rule.nth = { n: nth.n > 4 ? -1 : nth.n, weekday: nth.weekday }
		} else rule.monthDay = parts(day).d
	}
	return formatRule(rule)
}
