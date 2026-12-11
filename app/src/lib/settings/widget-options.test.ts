import { expect, test } from 'bun:test'
import { DAY_CHOICES, daysText, nearestDayChoice, widgetTitle } from './widget-options'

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
