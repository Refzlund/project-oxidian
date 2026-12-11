import { expect, test } from 'bun:test'
import { DAY_CHOICES, daysText, nearestDayChoice, widgetIdFrom, widgetTitle } from './widget-options'

test('the widget comes from the address, and follows it when the address changes', () => {
	expect(widgetIdFrom(new URL('http://app/widget-settings?widget=9'))).toBe(9)
	// The same page, opened again for another widget while the app is open.
	expect(widgetIdFrom(new URL('http://app/widget-settings?widget=10'))).toBe(10)
	expect(widgetIdFrom(new URL('http://app/widget-settings'))).toBeNaN()
	expect(widgetIdFrom(new URL('http://app/widget-settings?widget=9x'))).toBeNaN()
})

test('the days-ahead choices include the two weeks asked for, and stay within the widget’s 60', () => {
	const values = DAY_CHOICES.map((c) => c.value)
	expect(values).toContain(14)
	expect(Math.min(...values)).toBe(1)
	expect(Math.max(...values)).toBe(60)
})

test('a saved value selects the nearest choice', () => {
	expect(nearestDayChoice(14)).toBe(14)
	expect(nearestDayChoice(10)).toBe(7)
	expect(nearestDayChoice(45)).toBe(30)
	expect(nearestDayChoice(60)).toBe(60)
})

test('the wording names the widget and the days', () => {
	expect(widgetTitle('list')).toBe('List widget')
	expect(daysText(1)).toBe('Shows today’s events.')
	expect(daysText(14)).toBe('Shows events in the next 14 days, today included.')
})
