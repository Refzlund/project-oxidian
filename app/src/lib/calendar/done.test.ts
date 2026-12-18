import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, propertyNames, readCalendarSettings } from '@oxidian/calendar'
import { canMarkDone, markDoneCommand, markDonePlan } from './done'
import { entriesOf } from './entries'

const entryOf = (properties: Record<string, unknown>, settings = DEFAULT_SETTINGS) => entriesOf([{ fileId: 'f1', path: 'Calendar/Report.md', properties }], settings)[0]
const names = propertyNames(null)

describe('marking a deadline done', () => {
	test('a missing Done is ticked; a checkbox is ticked; text becomes the word; a list gains it', () => {
		expect(markDoneCommand(entryOf({ Start: '2026-12-11', Deadline: 7 }), names)).toEqual({ t: 'set-properties', fileId: 'f1', set: { Done: true }, expect: { Done: null } })
		expect(markDoneCommand(entryOf({ Start: '2026-12-11', Done: false }), names).set).toEqual({ Done: true })
		expect(markDoneCommand(entryOf({ Start: '2026-12-11', Done: 'Waiting' }), names).set).toEqual({ Done: 'Done' })
		expect(markDoneCommand(entryOf({ Start: '2026-12-11', Done: ['Started'] }), names)).toMatchObject({ set: { Done: ['Started', 'Done'] }, expect: { Done: ['Started'] } })
	})

	test('a vault reading done from another property gets the word, read through its lists', () => {
		const settings = readCalendarSettings({ 'Property Names': { done: ['Status'] } })
		const lists = propertyNames(settings.propertyNames)
		expect(lists.done[0]).toBe('Status')
		expect(markDoneCommand(entryOf({ Start: '2026-12-11' }, settings), lists).set).toEqual({ Done: 'Done' })
		expect(markDoneCommand(entryOf({ Start: '2026-12-11', Status: 'Open' }, settings), lists)).toMatchObject({ set: { Done: 'Done' }, expect: { Done: 'Open' } })
	})

	test('only a deadline that does not repeat can be marked done', () => {
		const state = {} as Parameters<typeof canMarkDone>[1]
		expect(canMarkDone(entryOf({ Start: '2026-12-11', Deadline: 7 }), state)).toBe(true)
		expect(canMarkDone(entryOf({ Start: '2026-12-11', Deadline: 7, Repeat: 'every week' }), state)).toBe(false)
		expect(canMarkDone(entryOf({ Start: '2026-12-11', Deadline: 7 }), null)).toBe(false)
	})
})

describe('Undo after Mark done', () => {
	test('puts back the text the note held, guarded by what Mark done wrote', () => {
		const { command, undo } = markDonePlan(entryOf({ Start: '2026-12-11', Deadline: 7, Done: 'Waiting' }), names)
		expect(command.set).toEqual({ Done: 'Done' })
		expect(undo).toEqual({ t: 'set-properties', fileId: 'f1', set: { Done: 'Waiting' }, expect: { Done: 'Done' } })
	})

	test('removes a Done the note did not have', () => {
		expect(markDonePlan(entryOf({ Start: '2026-12-11', Deadline: 7 }), names).undo).toEqual({ t: 'set-properties', fileId: 'f1', remove: ['Done'] })
	})
})
