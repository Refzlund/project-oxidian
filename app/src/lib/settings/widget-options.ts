/*
	What the widget settings screen (`/widget-settings`) offers, and its wording. The options are
	saved per widget on the phone (`setWidgetOptions`, WidgetOptions.kt).
*/

import type { WidgetKind } from '#lib/native/contract.ts'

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
			return 'List widget'
		case 'note':
			return 'Note widget'
	}
}

/** @description What a list widget with `days` shows, as a sentence. */
export function daysText(days: number): string {
	if (days <= 1) return 'Shows today’s events.'
	return `Shows events in the next ${days} days, today included.`
}

/**
 * @description The day choice closest to a saved value, so a value saved some other way still selects
 * one of the buttons.
 */
export function nearestDayChoice(days: number): number {
	return DAY_CHOICES.reduce((best, c) => (Math.abs(c.value - days) < Math.abs(best - days) ? c.value : best), DAY_CHOICES[0].value as number)
}
