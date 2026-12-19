import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '../calendars'
import { viewSubscription } from './view-subscription'

const settings = readCalendarSettings({ 'Color By': 'Project', 'Property Names': ['Location: Place'] })

describe('a view as a subscription', () => {
	const base = {
		filters: { or: ['file.inFolder("People")'] },
		views: [
			{ type: 'table', name: 'All' },
			{
				type: 'oxidian-calendar-month',
				name: 'Birthdays',
				filters: { and: ['!file.ext.endsWith("base")'] },
				'properties:start': ['Date of Birth'],
				repeatAll: 'Every year',
				repeatUntil: 'note.Date of Passing',
				colorBy: 'note.Side of Family',
				entryStyles: [{ conditions: [{ property: 'note.Nationality', operator: 'is', value: 'Danish' }, { property: 'file.name', operator: 'contains', value: 'a' }], icons: ['🇩🇰'] }],
				entryReminders: [{ conditions: [{ property: 'Group', operator: 'is', value: 'Family' }, { property: 'formula.age', operator: 'is', value: '50' }], reminders: ['On the day at 09:00'] }],
				bringIn: ['Holidays.base', 'Work.base#Deadlines']
			},
			{ type: 'oxidian-calendar', name: 'Plain', colorBy: 'file.mtime' }
		]
	}

	test("asks for the base's and the view's filters, every name the view reads, and what its rules compare", () => {
		const sub = viewSubscription(base, 'Birthdays', settings)
		expect(sub).not.toBeNull()
		expect(sub!.view).toBe('Birthdays')
		expect(sub!.filter).toEqual({ and: [base.filters, base.views[1].filters] })
		expect(sub!.names.start).toEqual(['Date of Birth', 'Start'])
		expect(sub!.props.slice(0, 2)).toEqual(['Date of Birth', 'Start'])
		// A location name brings its coordinates.
		expect(sub!.props).toEqual(expect.arrayContaining(['Place', 'Place Coordinates', 'Location', 'Location Coordinates']))
		// After the lists: Stop at, the rules' note properties and formulas, the view's Colour by.
		expect(sub!.props.slice(-5)).toEqual(['Date of Passing', 'Nationality', 'Group', 'formula.age', 'Side of Family'])
		// The vault's Colour by is the view's fallback only.
		expect(sub!.props).not.toContain('Project')
		// A formula is asked for by its id: a server that knows the base works it out (0.1.36+).
		expect(sub!.formulas).toEqual(['formula.age'])
		expect(sub!.unsupported).toEqual([])
		expect(sub!.repeatsAll).toBe(true)
		expect(sub!.bringIn).toEqual([
			{ base: 'Holidays.base', view: '' },
			{ base: 'Work.base', view: 'Deadlines' }
		])
	})

	test("each property once, capitals ignored", () => {
		const sub = viewSubscription(base, 'Birthdays', settings)!
		const lower = sub.props.map((p) => p.toLowerCase())
		expect(new Set(lower).size).toBe(lower.length)
	})

	test("a view without its own Colour by asks for the vault's; one Bases alone can answer is unsupported", () => {
		const plain = viewSubscription({ views: [{ type: 'oxidian-calendar', name: 'Plain' }] }, '', settings)!
		expect(plain.props).toContain('Project')
		expect(plain.filter).toEqual({ and: [] })
		expect(plain.repeatsAll).toBe(false)
		expect(plain.bringIn).toEqual([])
		expect(viewSubscription(base, 'Plain', settings)!.unsupported).toEqual(['file.mtime'])
	})

	test('the formulas its Sort, Colour by and chosen Properties read are asked for, each once', () => {
		const view = {
			type: 'oxidian-calendar',
			name: 'Plans',
			colorBy: 'formula.stage',
			sort: [{ property: 'formula.score', direction: 'ASC' }, { property: 'formula.stage', direction: 'DESC' }],
			order: ['file.name', 'formula.score', 'formula.days left', 'file.ctime']
		}
		const sub = viewSubscription({ views: [view] }, 'Plans', settings)!
		expect(sub.formulas).toEqual(['formula.stage', 'formula.score', 'formula.days left'])
		expect(sub.props.slice(-3)).toEqual(['formula.stage', 'formula.score', 'formula.days left'])
		// A chosen file property the phone can't read just isn't shown; a file property in the Sort is warned of.
		expect(sub.unsupported).toEqual([])
		expect(viewSubscription({ views: [{ ...view, sort: [{ property: 'file.ctime', direction: 'ASC' }] }] }, 'Plans', settings)!.unsupported).toEqual(['file.ctime'])
	})

	test('what only the chosen Properties show is listed as such, so the app asks for it last', () => {
		const view = {
			type: 'oxidian-calendar',
			name: 'Plans',
			'properties:start': ['Start', 'Date'],
			entryStyles: [{ conditions: [{ property: 'note.Owner', operator: 'is', value: 'Ada' }], icons: ['x'] }],
			order: ['file.name', 'Owner', 'Date', 'note.Room', 'formula.days left', 'room']
		}
		const sub = viewSubscription({ views: [view] }, 'Plans', settings)!
		// Owner is read by a rule and Date is a field's name: needed whatever is shown. `room` is Room again.
		expect(sub.shown).toEqual(['Room', 'formula.days left'])
		expect(sub.props.slice(-2)).toEqual(['Room', 'formula.days left'])
		expect(sub.formulas).toEqual(['formula.days left'])
	})

	test('no such view, or one that is not a calendar: nothing', () => {
		expect(viewSubscription(base, 'Missing', settings)).toBeNull()
		expect(viewSubscription(base, 'All', settings)).toBeNull()
		expect(viewSubscription(base, '', settings)).toBeNull()
		expect(viewSubscription(null, 'Birthdays', settings)).toBeNull()
	})
})
