/*
	What the widget settings screen (`/widget-settings`) offers, and its wording. The options are
	saved per widget on the phone (`setWidgetOptions`, WidgetOptions.kt).
*/

import type { WidgetKind } from '#lib/native/contract.ts'

/**
 * The list widget's "days ahead" choices; 14 was the example asked for. Bare numbers under the "Days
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
