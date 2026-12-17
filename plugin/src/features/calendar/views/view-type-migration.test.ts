import { describe, expect, test } from 'bun:test'
import { migrateViewTypes } from './view-type-migration'

const yaml = (text: string) => Bun.YAML.parse(text) as { views: Record<string, unknown>[] }

describe('old calendar views become Calendar views', () => {
	test('each keeps its name and options, and opens on the layout it was', () => {
		const text = [
			'filters:',
			'  and:',
			'    - file.inFolder("Calendar")',
			'views:',
			'  - type: oxidian-calendar-month',
			'    name: Main Calendar',
			'    weekNumbers: true',
			'  - type: table',
			'    name: All',
			'  - type: oxidian-calendar-week',
			'    name: Main Calendar (Weekly)',
			'  - type: "oxidian-calendar-schedule"',
			'    name: Main Calendar (Schedule)'
		].join('\n')
		const out = migrateViewTypes(text, 'oxidian-calendar')
		if (out === null) throw new Error('expected a change')
		expect(yaml(out).views).toEqual([
			{
				type: 'oxidian-calendar',
				mode: 'month',
				name: 'Main Calendar',
				weekNumbers: true
			},
			{ type: 'table', name: 'All' },
			{
				type: 'oxidian-calendar',
				mode: 'week',
				name: 'Main Calendar (Weekly)'
			},
			{
				type: 'oxidian-calendar',
				mode: 'schedule',
				name: 'Main Calendar (Schedule)'
			}
		])
		expect(out.startsWith('filters:\n  and:\n    - file.inFolder("Calendar")\n')).toBe(true)
	})

	test('a type written after other keys, and Windows line ends, are handled', () => {
		const text = 'views:\r\n  - name: Birthdays\r\n    type: oxidian-calendar-month\r\n    repeatAll: Every year\r\n'
		const out = migrateViewTypes(text, 'oxidian-calendar')
		expect(out).toBe('views:\r\n  - name: Birthdays\r\n    type: oxidian-calendar\r\n    mode: month\r\n    repeatAll: Every year\r\n')
	})

	test('a base with nothing old is left alone, and so is a second run', () => {
		expect(migrateViewTypes('views:\n  - type: oxidian-calendar\n    name: Calendar', 'oxidian-calendar')).toBeNull()
		const once = migrateViewTypes('views:\n  - type: oxidian-calendar-week\n    name: W', 'oxidian-calendar') ?? ''
		expect(migrateViewTypes(once, 'oxidian-calendar')).toBeNull()
		// An old type inside a longer word or a value elsewhere is not a view type.
		expect(migrateViewTypes('views:\n  - type: table\n    note: oxidian-calendar-week', 'oxidian-calendar')).toBeNull()
	})
})

describe('a view that already says how it opens', () => {
	test('keeps its mode, wherever the key sits, and gets no second one', () => {
		const before = 'views:\n  - type: oxidian-calendar-week\n    name: W\n    mode: schedule\n  - type: oxidian-calendar-month\n    name: M\n'
		expect(migrateViewTypes(before, 'oxidian-calendar')).toBe('views:\n  - type: oxidian-calendar\n    name: W\n    mode: schedule\n  - type: oxidian-calendar\n    mode: month\n    name: M\n')
		const after = 'views:\n  - mode: day\n    name: D\n    type: oxidian-calendar-week\n'
		expect(migrateViewTypes(after, 'oxidian-calendar')).toBe('views:\n  - mode: day\n    name: D\n    type: oxidian-calendar\n')
	})

	test("another view's mode, or a nested one, doesn't count", () => {
		const text = 'views:\n  - type: table\n    mode: x\n  - type: oxidian-calendar-month\n    name: M\n    sub:\n      mode: y\n'
		expect(yaml(migrateViewTypes(text, 'oxidian-calendar') ?? '').views[1]).toEqual({ type: 'oxidian-calendar', mode: 'month', name: 'M', sub: { mode: 'y' } })
	})

	test('an old week view showing one day opens on Day; three days stays Week', () => {
		const one = migrateViewTypes('views:\n  - type: oxidian-calendar-week\n    name: Today\n    days: "1"\n', 'oxidian-calendar') ?? ''
		expect(yaml(one).views[0].mode).toBe('day')
		const three = migrateViewTypes('views:\n  - type: oxidian-calendar-week\n    name: T\n    days: 3\n', 'oxidian-calendar') ?? ''
		expect(yaml(three).views[0].mode).toBe('week')
	})
})
