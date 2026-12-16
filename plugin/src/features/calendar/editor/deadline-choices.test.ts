import { describe, expect, test } from 'bun:test'
import { CUSTOM_DEADLINE, deadlineChoice, deadlineHint, deadlineValue, NO_DEADLINE } from './deadline-choices'
import { readEvent } from '@oxidian/calendar'
import { fieldPatch, formFromDraft, formFromEvent, newNoteProperties } from './event-form'

describe('the Deadline field', () => {
	test('a note\'s value picks the preset of the same length, else Custom', () => {
		expect(deadlineChoice('')).toBe(NO_DEADLINE)
		expect(deadlineChoice('7')).toBe('7')
		expect(deadlineChoice('1 week')).toBe('7')
		expect(deadlineChoice('2 weeks')).toBe('14')
		expect(deadlineChoice('10')).toBe(CUSTOM_DEADLINE)
		expect(deadlineChoice('3 hours')).toBe(CUSTOM_DEADLINE)
		expect(deadlineChoice('soon')).toBe(CUSTOM_DEADLINE)
	})

	test('a plain number of days is written as a number, anything else as typed', () => {
		expect(deadlineValue(' 7 ')).toBe(7)
		expect(deadlineValue('1.5')).toBe(1.5)
		expect(deadlineValue('2 weeks')).toBe('2 weeks')
	})

	test('the hint says when it starts counting down, from the start time as the engine does', () => {
		expect(deadlineHint('7', '2026-12-31', null)).toBe('Counts down from Thu 24 Dec to its start.')
		expect(deadlineHint('1.5', '2026-12-31', null)).toBe('Counts down from Tue 29 Dec to its start.')
		expect(deadlineHint('3 hours', '2026-12-31', 15 * 60)).toBe('Counts down on the day itself, up to its start.')
		expect(deadlineHint('3 hours', '2026-12-31', 60)).toBe('Counts down from Wed 30 Dec to its start.')
		expect(deadlineHint('2 weeks', '2027-01-05', null)).toBe('Counts down from Tue 22 Dec 2026 to its start.')
		expect(deadlineHint('', '2026-12-31', null)).toBeNull()
		expect(deadlineHint('soon', '2026-12-31', null)).toBeNull()
	})

	test('an existing note opens with its Deadline, unreadable ones visible, and an untouched form writes nothing', () => {
		const open = (props: Record<string, unknown>) => formFromEvent(readEvent({ Start: '2026-12-31', ...props }, 'X')!, { Start: '2026-12-31', ...props }, null, 'Europe/Copenhagen')
		const seven = open({ Deadline: 7 })
		expect(seven.deadline).toBe('7')
		expect(fieldPatch(seven, { ...seven })).toEqual({ set: {}, remove: [], add: {}, drop: {} })
		expect(open({ Deadline: '2 weeks' }).deadline).toBe('2 weeks')
		const broken = open({ Deadline: true })
		expect(broken.deadline).toBe('true')
		expect(fieldPatch(broken, { ...broken, deadline: '' }).remove).toEqual(['Deadline'])
		expect(open({}).deadline).toBe('')
	})

	test('saving writes Deadline when set, removes it when cleared, and a new note carries it', () => {
		const before = formFromDraft({ start: '2026-12-31', startMinutes: null })
		expect(fieldPatch(before, { ...before, deadline: '7' }).set).toEqual({ Deadline: 7 })
		expect(fieldPatch({ ...before, deadline: '7' }, { ...before, deadline: '' }).remove).toEqual(['Deadline'])
		expect(fieldPatch(before, before).set).toEqual({})
		expect(newNoteProperties({ ...before, deadline: '2 weeks' }, null).Deadline).toBe('2 weeks')
		expect('Deadline' in newNoteProperties(before, null)).toBe(false)
	})
})
