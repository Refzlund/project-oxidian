import { describe, expect, test } from 'bun:test'
import { applyPatch, expand, readEvent } from '@oxidian/calendar'
import {
	fieldPatch,
	formEvent,
	formFromDraft,
	formFromEvent,
	newNoteProperties,
	onlyRepeatFieldsChanged,
	otherFieldsChanged,
	retitle,
	timesChanged,
	timesPatch,
	timesProblem,
	withStart,
	type EventForm
} from './event-form'

const ZONE = 'Europe/Copenhagen'

describe('a new event', () => {
	test('a timed draft lasts an hour', () => {
		const form = formFromDraft({ start: '2026-12-16', startMinutes: 23 * 60 + 30 })
		expect([form.startDay, form.startMinutes, form.endDay, form.endMinutes]).toEqual(['2026-12-16', 1410, '2026-12-17', 30])
		expect(form.allDay).toBe(false)
	})

	test('writes the design properties, and nothing it does not need', () => {
		const form: EventForm = { ...formFromDraft({ start: '2026-12-15', startMinutes: 8 * 60, end: { day: '2026-12-15', minutes: 15 * 60 } }), repeat: 'Every week on Tue, Wed and Thu', pauses: ['2026-12-21 to 2027-01-03'], reminders: ['10 minutes before'], location: 'Stationsvej 11, 5492 Vissenbjerg, Denmark', coordinates: '55.3848, 10.1373 #8c1f2a0b' }
		expect(newNoteProperties(form, null)).toEqual({
			Start: '2026-12-15T08:00',
			End: '2026-12-15T15:00',
			Repeat: 'Every week on Tue, Wed and Thu',
			Reminders: ['10 minutes before'],
			Location: 'Stationsvej 11, 5492 Vissenbjerg, Denmark',
			'Repeat Pauses': ['2026-12-21 to 2027-01-03'],
			'Location Coordinates': '55.3848, 10.1373 #8c1f2a0b'
		})
	})

	test('one all-day day has no End; an emptied reminder list is None', () => {
		const form: EventForm = { ...formFromDraft({ start: '2026-12-24', startMinutes: null }), reminders: [], title: 'x' }
		expect(newNoteProperties(form, 'Lunch w/ Oliver')).toEqual({ Start: '2026-12-24', Title: 'Lunch w/ Oliver', Reminders: ['None'] })
	})

	test('pauses are not written for an event that does not repeat', () => {
		const form: EventForm = { ...formFromDraft({ start: '2026-12-24', startMinutes: null }), pauses: ['2026-12-25'] }
		expect(newNoteProperties(form, null)).toEqual({ Start: '2026-12-24' })
	})

	test('the end must come after the start', () => {
		const form = formFromDraft({ start: '2026-12-16', startMinutes: 600 })
		expect(timesProblem(form)).toBeNull()
		expect(timesProblem({ ...form, endMinutes: 600 })).not.toBeNull()
		expect(timesProblem({ ...form, allDay: true, endDay: '2026-12-15' })).not.toBeNull()
	})

	test('moving the start keeps the length', () => {
		const form = formFromDraft({ start: '2026-12-16', startMinutes: 600, end: { day: '2026-12-16', minutes: 690 } })
		const moved = withStart(form, { day: '2026-12-17', minutes: 1410 })
		expect([moved.endDay, moved.endMinutes]).toEqual(['2026-12-18', 60])
		const allDay = withStart({ ...form, allDay: true, endDay: '2026-12-18' }, { day: '2026-12-20', minutes: 600 })
		expect(allDay.endDay).toBe('2026-12-22')
	})
})

describe('an existing event', () => {
	const properties = {
		Start: '2026-12-15T08:00',
		End: '2026-12-15T15:00',
		Repeat: 'Every week on Tue, Wed and Thu',
		'Repeat Pauses': ['2026-12-21 to 2027-01-03', '2027-02-10'],
		'Repeat Changes': ['2026-12-16 08:00-13:00'],
		Calendar: 'Work',
		Location: 'Somewhere',
		'Some other': 'kept'
	}
	const event = readEvent(properties, 'Work day')!

	test('opens at an occurrence, in its own times', () => {
		const occurrence = expand(event, '2026-12-17', '2026-12-17', ZONE)[0]
		const form = formFromEvent(event, properties, occurrence, ZONE)
		expect([form.startDay, form.startMinutes, form.endDay, form.endMinutes]).toEqual(['2026-12-17', 480, '2026-12-17', 900])
		expect(form.reminders).toBeNull()
		expect(form.pauses).toEqual(['2026-12-21 to 2027-01-03', '2027-02-10'])
	})

	test('an event with a Time Zone opens in that zone, wherever the viewer is', () => {
		const zoned = { Start: '2026-12-15T09:00', End: '2026-12-15T10:00', 'Time Zone': 'America/New_York', Repeat: 'Every day' }
		const e = readEvent(zoned, 'Call')!
		const occurrence = expand(e, '2026-12-16', '2026-12-16', ZONE)[0]
		// 09:00 in New York is 15:00 in Copenhagen.
		expect(occurrence.startMinutes).toBe(15 * 60)
		const form = formFromEvent(e, zoned, occurrence, ZONE)
		expect([form.startDay, form.startMinutes, form.zone]).toEqual(['2026-12-16', 540, 'America/New_York'])
	})

	test('a cleared Reminders property means none, not the defaults', () => {
		const form = formFromEvent(readEvent({ Start: '2026-12-15', Reminders: null }, 'x')!, { Start: '2026-12-15', Reminders: null }, null, ZONE)
		expect(form.reminders).toEqual([])
	})

	test('saving unchanged writes nothing', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		expect(fieldPatch(form, { ...form })).toEqual({ set: {}, remove: [], add: {}, drop: {} })
		expect(timesChanged(form, { ...form })).toBe(false)
		expect(otherFieldsChanged(form, { ...form })).toBe(false)
	})

	test('lists change item by item, so items added elsewhere survive', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		const edited = { ...form, pauses: ['2026-12-21 to 2027-01-03', '2027-03-01'] }
		const patch = fieldPatch(form, edited)
		expect(patch.drop).toEqual({ 'Repeat Pauses': ['2027-02-10'] })
		expect(patch.add).toEqual({ 'Repeat Pauses': ['2027-03-01'] })
		// Meanwhile the phone added a pause.
		const onDisk: Record<string, unknown> = { ...properties, 'Repeat Pauses': [...properties['Repeat Pauses'], '2027-04-01'] }
		applyPatch(onDisk, patch)
		expect(onDisk['Repeat Pauses']).toEqual(['2026-12-21 to 2027-01-03', '2027-04-01', '2027-03-01'])
		expect(onlyRepeatFieldsChanged(form, edited)).toBe(true)
	})

	test('cleared fields are removed; unknown properties are kept', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		const patch = fieldPatch(form, { ...form, location: '', reminders: ['1 hour before'] })
		expect(patch.remove).toEqual(['Location'])
		expect(patch.set).toEqual({ Reminders: ['1 hour before'] })
		const onDisk: Record<string, unknown> = { ...properties }
		applyPatch(onDisk, patch)
		expect(onDisk['Some other']).toBe('kept')
		expect(otherFieldsChanged(form, { ...form, location: '' })).toBe(true)
	})

	test('a picked place writes coordinates; picking none removes them', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		expect(fieldPatch(form, { ...form, location: 'There', coordinates: '1, 2 #00000000' }).set).toEqual({ Location: 'There', 'Location Coordinates': '1, 2 #00000000' })
		expect(fieldPatch(form, { ...form, location: '[[Work]]', coordinates: null }).remove).toEqual(['Location Coordinates'])
		// A typed address leaves the old coordinates, which stop applying by their fingerprint.
		expect(fieldPatch(form, { ...form, location: 'Typed' }).remove).toEqual([])
	})

	test('times patch: Start and End', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		expect(timesPatch({ ...form, startMinutes: 540 }).set).toEqual({ Start: '2026-12-15T09:00', End: '2026-12-15T15:00' })
		expect(timesPatch({ ...form, allDay: true, endDay: '2026-12-15' })).toEqual({ set: { Start: '2026-12-15' }, remove: ['End'], add: {}, drop: {} })
	})

	test('formEvent reads back what the form shows', () => {
		const form = formFromEvent(event, properties, null, ZONE)
		const back = formEvent(form, 'Work day')
		expect(back.rule).toEqual(event.rule)
		expect(back.pauses).toEqual(event.pauses)
		expect(back.changes).toEqual(event.changes)
	})
})

describe('retitle', () => {
	const none = () => false
	test('a title that can be the name renames the note', () => {
		expect(retitle('Gym', 'Event 2026-12-16 19.24', true, none)).toEqual({ rename: 'Gym', title: 'remove' })
		expect(retitle('Gym', 'Old', false, none)).toEqual({ rename: 'Gym', title: 'keep' })
	})

	test('a title a name cannot hold goes in Title', () => {
		expect(retitle('Lunch w/ Oliver', 'Lunch', false, none)).toEqual({ rename: null, title: 'Lunch w/ Oliver' })
		expect(retitle('', 'Lunch', false, none)).toEqual({ rename: null, title: '' })
	})

	test('a name another note has goes in Title', () => {
		expect(retitle('Gym', 'Gym 2026-12-16', false, (n) => n === 'Gym')).toEqual({ rename: null, title: 'Gym' })
	})
})

describe('the length shown beside the end', () => {
	test('timed events in hours and minutes, across days with days; all-day spans in days', async () => {
		const { lengthText } = await import('./event-form')
		const at = (startDay: string, startMinutes: number, endDay: string, endMinutes: number, allDay = false) => ({ allDay, startDay, endDay, startMinutes, endMinutes })
		expect(lengthText(at('2026-12-11', 540, '2026-12-11', 630))).toBe('1 h 30 min')
		expect(lengthText(at('2026-12-11', 540, '2026-12-11', 600))).toBe('1 h')
		expect(lengthText(at('2026-12-11', 540, '2026-12-11', 555))).toBe('15 min')
		expect(lengthText(at('2026-12-11', 1320, '2026-12-13', 180))).toBe('1 day 5 h')
		expect(lengthText(at('2026-12-11', 0, '2026-12-13', 0, true))).toBe('3 days')
		expect(lengthText(at('2026-12-11', 0, '2026-12-11', 0, true))).toBeNull()
		expect(lengthText(at('2026-12-11', 600, '2026-12-11', 540))).toBeNull()
	})
})

describe('the event colour pop-up', () => {
	test('Automatic first (the colour without one of its own), then the palette, and custom last', async () => {
		const { colorChoices, PALETTE } = await import('./event-colors')
		const choices = colorChoices('#4f6bed', null)
		expect(choices[0]).toEqual({ value: 'automatic', label: 'Automatic', css: '#4f6bed' })
		expect(choices.slice(1, -1).map((c) => c.label)).toEqual(PALETTE.map((c) => c.name))
		expect(choices.at(-1)).toEqual({ value: 'custom', label: 'Custom colour…', css: '' })
	})

	test('which swatch is ringed, and what a pick stores', async () => {
		const { chosenColor, colorChoices, storedColor } = await import('./event-colors')
		expect(chosenColor(colorChoices('#4f6bed', null), null)).toBe('automatic')
		expect(chosenColor(colorChoices('#4f6bed', 'F6BF26'), 'F6BF26')).toBe('#f6bf26')
		const custom = colorChoices('#4f6bed', '123456')
		expect(custom.at(-1)?.css).toBe('#123456')
		expect(chosenColor(custom, '123456')).toBe('custom')
		expect(storedColor('automatic')).toBeNull()
		expect(storedColor('#f6bf26')).toBe('f6bf26')
	})

	test('only 3 or 6 digits are a hex, as the engine reads them: 4 and 5 are left as written', async () => {
		const { colorCss } = await import('./event-colors')
		const { colorOf } = await import('@oxidian/calendar')
		expect(colorCss('F6B')).toBe('#f6b')
		expect(colorCss('F6BF26')).toBe('#f6bf26')
		for (const text of ['f6bf', 'f6bf2']) expect(colorCss(text)).toBe(colorOf(text, null, '#000000'))
	})

	test('the colour button names the colour it shows', async () => {
		const { colorLabel } = await import('./event-colors')
		expect(colorLabel(null)).toBe('Colour: Automatic')
		expect(colorLabel('F6BF26')).toBe('Colour: Banana')
		expect(colorLabel('123456')).toBe('Colour: custom, #123456')
	})
})
