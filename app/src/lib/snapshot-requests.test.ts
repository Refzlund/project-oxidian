import { describe, expect, test } from 'bun:test'
import type { CalendarView, Snapshot } from './native/contract'
import { SnapshotRequests, snapshotChanged } from './snapshot-requests'

const view = (pref: CalendarView['pref'], shown: { base: string; view: string } | null): CalendarView => ({
	pref,
	shown: shown ? { ...shown, mode: 'month', weekNumbers: true, days: null, firstHour: 7, weekHeadings: false, sources: [] } : null,
	choices: [],
	warnings: []
})
const snapshot = (calendar: CalendarView, updated = 100): Snapshot => ({ events: [], calendar, calendars: null, calendarsFileId: null, notes: {}, updated })

describe('which snapshot answer is kept', () => {
	test('only the newest request’s answer is kept', () => {
		const requests = new SnapshotRequests()
		const poll = requests.start()
		const edit = requests.start()
		expect(requests.keeps(poll)).toBe(false)
		expect(requests.keeps(edit)).toBe(true)
	})

	test('a calendar switch’s answer wins over every request already under way (a slow poll asked before it)', () => {
		const requests = new SnapshotRequests()
		const slowPoll = requests.start()
		// The switch answers first and is applied unconditionally; then it overrules what was asked before.
		requests.overrule()
		expect(requests.keeps(slowPoll)).toBe(false)
		// A poll asked after the switch sees the switched calendar and is kept.
		expect(requests.keeps(requests.start())).toBe(true)
	})
})

describe('a polled snapshot replaces the one shown', () => {
	const auto = snapshot(view('auto', { base: 'Calendar/Calendar.base', view: 'Calendar' }))

	test('when the calendar changed though the data didn’t: another pref, or the view it resolves to', () => {
		expect(snapshotChanged(auto, snapshot(view('folders', null)))).toBe(true)
		expect(snapshotChanged(auto, snapshot(view('auto', { base: 'Calendar/Calendar.base', view: 'Agenda' })))).toBe(true)
		expect(snapshotChanged(auto, snapshot(view({ base: 'Calendar/Calendar.base', view: 'Calendar' }, { base: 'Calendar/Calendar.base', view: 'Calendar' })))).toBe(true)
	})

	test('when the data is newer; not when nothing changed', () => {
		expect(snapshotChanged(auto, snapshot(view('auto', { base: 'Calendar/Calendar.base', view: 'Calendar' }), 200))).toBe(true)
		expect(snapshotChanged(auto, snapshot(view('auto', { base: 'Calendar/Calendar.base', view: 'Calendar' })))).toBe(false)
	})
})
