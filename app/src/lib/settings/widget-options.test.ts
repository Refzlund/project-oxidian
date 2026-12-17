import { expect, test } from 'bun:test'
import {
	alwaysRingsText,
	DAY_CHOICES,
	DEADLINE_DEFAULTS,
	MAX_CHOICES,
	MONTH_STYLE_CHOICES,
	monthStyleText,
	nearestChoice,
	nearestDayChoice,
	overdueFirstText,
	STYLE_CHOICES,
	timeUsedText,
	urgencyText,
	WITHIN_CHOICES,
	widgetIdFrom,
	widgetLine,
	widgetTitle
} from './widget-options'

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

test('the wording names the widget', () => {
	expect(widgetTitle('list')).toBe('Schedule widget')
	expect(widgetTitle('strip')).toBe('Deadline strip')
})

test('the deadline defaults are the phone’s', () => {
	expect(DEADLINE_DEFAULTS).toEqual({
		show: true,
		style: 'bars',
		max: 3,
		within: 30,
		timeUsed: true,
		urgency: true,
		overdueFirst: true,
		alwaysRings: false,
		monthStyle: 'one'
	})
})

test('every default is one of the choices offered for it', () => {
	expect(STYLE_CHOICES.map((c) => c.value)).toContain(DEADLINE_DEFAULTS.style)
	expect(MAX_CHOICES.map((c) => c.value)).toContain(DEADLINE_DEFAULTS.max)
	expect(WITHIN_CHOICES.map((c): number => c.value)).toContain(DEADLINE_DEFAULTS.within)
	expect(MONTH_STYLE_CHOICES.map((c) => c.value)).toContain(DEADLINE_DEFAULTS.monthStyle)
	// One at a time is the month widget's default, so it comes first.
	expect(MONTH_STYLE_CHOICES[0].value).toBe('one')
})

test('the choices stay within the phone’s limits', () => {
	expect(MAX_CHOICES.map((c) => c.value)).toEqual([1, 2, 3, 4, 5])
	const within = WITHIN_CHOICES.map((c) => c.value)
	expect(within).toEqual([7, 14, 30, 60, 90, 365])
	expect(Math.max(...within)).toBe(365)
})

test('a saved value selects the nearest choice of any list', () => {
	expect(nearestChoice(WITHIN_CHOICES, 30)).toBe(30)
	expect(nearestChoice(WITHIN_CHOICES, 1)).toBe(7)
	expect(nearestChoice(WITHIN_CHOICES, 200)).toBe(90)
	expect(nearestChoice(WITHIN_CHOICES, 300)).toBe(365)
	expect(nearestChoice(MAX_CHOICES, 9)).toBe(5)
	// Equally close: the first wins.
	expect(nearestChoice(WITHIN_CHOICES, 45)).toBe(30)
})

test('each switch’s detail says what its current value does', () => {
	expect(timeUsedText(true)).not.toBe(timeUsedText(false))
	expect(urgencyText(false)).toBe('Each deadline keeps its note’s own colour.')
	expect(overdueFirstText(true)).toBe('Overdue deadlines come first.')
	expect(alwaysRingsText(false)).toBe('1 to 3 deadlines show as bars, 4 or more as rings.')
	expect(monthStyleText('lanes')).toContain('thin line')
	expect(monthStyleText('one')).toContain('Tap its chip')
})

test('each placed widget is summed up in a few words', () => {
	const base = { opacity: 85, days: 7, note: null, deadlines: { ...DEADLINE_DEFAULTS } }
	expect(widgetLine({ ...base, kind: 'list' })).toBe('Next 7 days, deadlines as bars')
	expect(widgetLine({ ...base, kind: 'list', days: 1, deadlines: { ...DEADLINE_DEFAULTS, show: false } })).toBe('Today, no deadlines')
	expect(widgetLine({ ...base, kind: 'month' })).toBe('Deadlines marked one at a time')
	expect(widgetLine({ ...base, kind: 'month', deadlines: { ...DEADLINE_DEFAULTS, monthStyle: 'lanes' } })).toBe('Deadlines in lanes')
	expect(widgetLine({ ...base, kind: 'strip' })).toBe('Due within 30 days')
	expect(widgetLine({ ...base, kind: 'note' })).toBe('No note picked')
	expect(widgetLine({ ...base, kind: 'note', note: { kind: 'note', fileId: 'f', path: 'Lists/Groceries.md' } })).toBe('Groceries')
	expect(widgetLine({ ...base, kind: 'note', note: { kind: 'daily', folder: 'Calendar/Notes', format: 'YYYY-MM-DD', path: 'Calendar/Notes/2026-12-17.md' } })).toBe('Daily note')
	expect(widgetLine({ ...base, kind: 'day' })).toBe('Today’s events')
})
