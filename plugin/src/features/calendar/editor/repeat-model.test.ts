import { describe, expect, test } from 'bun:test'
import { formatRule, parseRule } from '@oxidian/calendar'
import { choiceFor, followStart, modelFromRule, monthModeLabels, repeatChoices, repeatPresets, ruleFromModel, type MonthMode, type RepeatModel } from './repeat-model'

// 2026-12-16 is a Wednesday, the 3rd Wednesday of its month.
const WED = '2026-12-16'

describe('repeat presets', () => {
	test('name the start day', () => {
		expect(repeatPresets(WED)).toEqual([
			{ label: "Don't repeat", value: '' },
			{ label: 'Every day', value: 'Every day' },
			{ label: 'Every week on Wednesday', value: 'Every week on Wed' },
			{ label: 'Every weekday (Mon to Fri)', value: 'Every weekday' },
			{ label: 'Every month on the 16th', value: 'Every month on the 16th' },
			{ label: 'Every year', value: 'Every year' }
		])
	})

	test('every value reads back to itself', () => {
		for (const day of ['2026-01-01', '2026-02-28', '2028-02-29', '2026-12-31', WED]) {
			for (const { value } of repeatPresets(day).slice(1)) {
				const rule = parseRule(value)
				expect(rule).not.toBeNull()
				expect(formatRule(rule!)).toBe(value)
			}
		}
	})

	test("an event's own rule is listed when it is no preset, and selected as written", () => {
		const choices = repeatChoices(WED, 'Every 2 weeks on Mon')
		expect(choices.at(-1)).toEqual({ label: 'Every 2 weeks on Mon', value: 'Every 2 weeks on Mon' })
		expect(choiceFor(WED, 'Every 2 weeks on Mon')).toBe('Every 2 weeks on Mon')
	})

	test('a preset written with other capitals selects the preset', () => {
		expect(repeatChoices(WED, 'every week on wednesday')).toHaveLength(6)
		expect(choiceFor(WED, 'every week on wednesday')).toBe('Every week on Wed')
	})

	test('unreadable text is kept as its own entry', () => {
		expect(repeatChoices(WED, 'whenever').at(-1)?.value).toBe('whenever')
		expect(choiceFor(WED, 'whenever')).toBe('whenever')
	})
})

describe('followStart', () => {
	test('a weekly or monthly preset follows the start day', () => {
		expect(followStart('Every week on Wed', WED, '2026-12-17')).toBe('Every week on Thu')
		expect(followStart('Every month on the 16th', WED, '2026-12-20')).toBe('Every month on the 20th')
	})

	test('any other rule is left alone', () => {
		expect(followStart('Every week on Mon', WED, '2026-12-17')).toBe('Every week on Mon')
		expect(followStart('Every day', WED, '2026-12-17')).toBe('Every day')
		expect(followStart('', WED, '2026-12-17')).toBe('')
	})
})

describe('the Custom builder', () => {
	const roundTrip = (text: string) => {
		const rule = parseRule(text)!
		return formatRule(ruleFromModel(modelFromRule(rule, WED), WED))
	}

	test('reads back every form the design lists (for an event on its own day)', () => {
		expect(roundTrip('Every 2 days')).toBe('Every 2 days')
		expect(roundTrip('Every weekday')).toBe('Every weekday')
		expect(roundTrip('Every week on Tue, Wed and Thu')).toBe('Every week on Tue, Wed and Thu')
		expect(roundTrip('Every 2 weeks on Mon')).toBe('Every 2 weeks on Mon')
		expect(roundTrip('Every month on the last day')).toBe('Every month on the last day')
		expect(roundTrip('Every month on the 3rd Wednesday')).toBe('Every month on the 3rd Wednesday')
		expect(roundTrip('Every month on the last Wednesday')).toBe('Every month on the last Wednesday')
		expect(roundTrip('Every 3 years')).toBe('Every 3 years')
	})

	test('no rule starts as every week on the start weekday', () => {
		expect(modelFromRule(null, WED)).toEqual({ interval: 1, freq: 'week', weekdays: [3], monthMode: 'day', workdays: false })
	})

	test('every field combination makes a rule that reads back', () => {
		const modes: MonthMode[] = ['day', 'nth', 'lastDay', 'lastWeekday']
		for (const freq of ['day', 'week', 'month', 'year'] as const) {
			for (const interval of [1, 2, 0, 1500, 2.6]) {
				for (const monthMode of modes) {
					for (const weekdays of [[], [1, 5], [7, 7, 2]]) {
						for (const workdays of [false, true]) {
							const model: RepeatModel = { freq, interval, monthMode, weekdays, workdays }
							const text = formatRule(ruleFromModel(model, '2026-12-31'))
							expect(formatRule(parseRule(text)!)).toBe(text)
						}
					}
				}
			}
		}
	})

	test('an empty weekday choice falls back to the start weekday', () => {
		expect(formatRule(ruleFromModel({ freq: 'week', interval: 1, weekdays: [], monthMode: 'day', workdays: false }, WED))).toBe('Every week on Wed')
	})

	test('a 5th weekday stays the 5th', () => {
		// 2026-12-29 is the 5th Tuesday of December 2026.
		const rule = ruleFromModel({ freq: 'month', interval: 1, weekdays: [], monthMode: 'nth', workdays: false }, '2026-12-29')
		expect(formatRule(rule)).toBe('Every month on the 5th Tuesday')
	})

	test('month mode labels name the start', () => {
		expect(monthModeLabels(WED)).toEqual({
			day: 'On the 16th',
			nth: 'On the 3rd Wednesday',
			lastDay: 'On the last day',
			lastWeekday: 'On the last Wednesday'
		})
	})
})
