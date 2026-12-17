/*
	What the widget settings screen (`/widget-settings`) offers, and its wording. The options are
	saved per widget on the phone (`setWidgetOptions`, WidgetOptions.kt).
*/

import type { DeadlineOptions, WidgetKind, WidgetOptions } from '#lib/native/contract.ts'

/**
 * The list widget's "days ahead" choices; 14 was the example asked for. The largest must stay the widget's
 * own limit, `WidgetOptions.MAX_DAYS` (60) in WidgetOptions.kt, which clamps anything larger. Bare numbers under the "Days
 * ahead" heading: six worded choices ("2 weeks") don't fit across a phone, and the last was cut off.
 */
export const DAY_CHOICES = [
	{ value: 1, label: 'Today' },
	{ value: 3, label: '3' },
	{ value: 7, label: '7' },
	{ value: 14, label: '14' },
	{ value: 30, label: '30' },
	{ value: 60, label: '60' }
] as const

/**
 * @description The widget a screen is for, from its address (`?widget=ID`); NaN when it names none.
 * → KEY: pages must DERIVE it from the current address, never read it once: with the app already open, a
 *   second widget's Settings (or note picker) arrives as a new `?widget=` on the same page, which SvelteKit
 *   keeps; a page that read it once went on changing the first widget.
 */
export function widgetIdFrom(url: { readonly searchParams: { get(name: string): string | null } }): number {
	const raw = url.searchParams.get('widget')
	return raw !== null && /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN
}

/** @description The screen's title for a kind of widget. */
export function widgetTitle(kind: WidgetKind): string {
	switch (kind) {
		case 'month':
			return 'Month widget'
		case 'day':
			return 'Day widget'
		case 'list':
			return 'Schedule widget'
		case 'note':
			return 'Note widget'
		case 'strip':
			return 'Deadline strip'
	}
}

/**
 * @description One placed widget's settings in a few words, for its row on the Widgets page ("Next 7 days,
 * deadlines as bars").
 */
export function widgetLine(options: WidgetOptions): string {
	const d = options.deadlines
	switch (options.kind) {
		case 'list': {
			const days = options.days <= 1 ? 'Today' : `Next ${options.days} days`
			return `${days}, ${d.show ? `deadlines as ${d.style}` : 'no deadlines'}`
		}
		case 'month':
			return d.show ? (d.monthStyle === 'lanes' ? 'Deadlines in lanes' : 'Deadlines marked one at a time') : 'No deadlines'
		case 'strip':
			return `Due within ${d.within} ${d.within === 1 ? 'day' : 'days'}`
		case 'note':
			return options.note?.kind === 'daily' ? 'Daily note' : options.note ? options.note.path.replace(/^.*\//, '').replace(/\.md$/i, '') : 'No note picked'
		case 'day':
			return 'Today’s events'
	}
}

/**
 * @description The day choice closest to a saved value, so a value saved some other way still selects
 * one of the buttons.
 */
export function nearestDayChoice(days: number): number {
	return nearestChoice(DAY_CHOICES, days)
}

/**
 * @description The choice whose value is closest to `value` (the first of two equally close), so a value saved
 * some other way, or clamped by the phone, still selects one of the buttons.
 * @param choices - the buttons offered, never empty
 */
export function nearestChoice(choices: readonly { value: number }[], value: number): number {
	return choices.reduce((best, c) => (Math.abs(c.value - value) < Math.abs(best - value) ? c.value : best), choices[0].value)
}


/*
	──────────────────────────────
	          Deadlines
	──────────────────────────────
	A deadline is a calendar note with a `Deadline` property (its lead-up); the widgets show how much of the
	lead-up is used. Each kind reads its own fields of `DeadlineOptions` (see contract.ts).
*/

/**
 * The deadline options a widget starts with. → KEY: mirrors the native defaults (DeadlineOptions.kt); only the
 * mock and the screen's state before its first load read it, never to fill in what the phone sent.
 */
export const DEADLINE_DEFAULTS: DeadlineOptions = {
	show: true,
	style: 'bars',
	max: 3,
	within: 30,
	timeUsed: true,
	urgency: true,
	overdueFirst: true,
	alwaysRings: false,
	monthStyle: 'one'
}

/** The deadline options that are on/off switches, derived from `DeadlineOptions` so a new one can't be missed. */
export type DeadlineSwitch = { [K in keyof DeadlineOptions]: DeadlineOptions[K] extends boolean ? K : never }[keyof DeadlineOptions]

/** The list widget's bars or rings. */
export const STYLE_CHOICES = [
	{ value: 'bars', label: 'Bars' },
	{ value: 'rings', label: 'Rings' }
] as const satisfies readonly { value: DeadlineOptions['style']; label: string }[]

/** How many bars the list widget shows before folding the rest into "+2 more"; the phone allows 1–5. */
export const MAX_CHOICES = [1, 2, 3, 4, 5].map((value) => ({ value, label: String(value) }))

/**
 * "Due within" choices, in days. The largest must stay the phone's own limit (365), which clamps anything larger;
 * bare numbers for the same reason as DAY_CHOICES.
 */
export const WITHIN_CHOICES = [
	{ value: 7, label: '7' },
	{ value: 14, label: '14' },
	{ value: 30, label: '30' },
	{ value: 60, label: '60' },
	{ value: 90, label: '90' },
	{ value: 365, label: '365' }
] as const

/** The month widget's two ways of showing deadlines. */
export const MONTH_STYLE_CHOICES = [
	{ value: 'one', label: 'One at a time' },
	{ value: 'lanes', label: 'Lanes' }
] as const satisfies readonly { value: DeadlineOptions['monthStyle']; label: string }[]

/** Which notes are deadlines, for the read-only line under the list widget's and the strip's options. */
export const DEADLINE_SOURCE_TEXT = 'A note is a deadline when it has a Deadline property, such as 14 or 2 weeks.'

/** @description What the bars and rings fill with, as the detail under the "Show time used" switch. */
export function timeUsedText(timeUsed: boolean): string {
	return timeUsed ? 'They fill up as the lead-up passes.' : 'They show the time left, and empty as it runs out.'
}

/** @description What the urgency switch does, as the detail under it. */
export function urgencyText(urgency: boolean): string {
	return urgency ? 'The countdown and the fill change colour as a deadline gets close.' : 'Each deadline keeps its note’s own colour.'
}

/** @description What the overdue switch does, as the detail under it. */
export function overdueFirstText(overdueFirst: boolean): string {
	return overdueFirst ? 'Overdue deadlines come first.' : 'Everything in order of when it’s due.'
}

/** @description What the strip's "Always show rings" switch does, as the detail under it. */
export function alwaysRingsText(alwaysRings: boolean): string {
	return alwaysRings ? 'Rings, however many deadlines there are.' : '1 to 3 deadlines show as bars, 4 or more as rings.'
}

/** @description What a month widget's deadline style looks like, in one line. */
export function monthStyleText(style: DeadlineOptions['monthStyle']): string {
	return style === 'lanes'
		? 'Each deadline is a thin line in its colour under the dates, ending on its due day.'
		: 'Only the selected deadline tints its days. Tap its chip on the widget to select it, and again to open it.'
}
