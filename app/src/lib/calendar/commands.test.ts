import { describe, expect, test } from 'bun:test'
import { applyPatch, deleteOccurrence, expand, moveOccurrence, readEvent, splitOff, type PropertyPatch } from '@oxidian/calendar'
import { editCommands, expectFor, folderOfPath, patchCommand } from './commands'

const work = {
	Start: '2026-12-01T08:00',
	End: '2026-12-01T15:00',
	Repeat: 'Every week on Tue, Wed and Thu',
	'Repeat Pauses': ['2026-12-03'],
	'Repeat Changes': ['2026-12-09 08:00-13:00'],
	Calendar: 'Work'
}
const event = readEvent(work, 'Work')!
const occurrenceOn = (original: string) => expand(event, '2026-12-01', '2026-12-31', 'Europe/Copenhagen').find((o) => o.original === original)!

/** Applies a set-properties command's fields to properties the way the server's patch does. */
function applyCommand(properties: Record<string, unknown>, cmd: ReturnType<typeof patchCommand>) {
	if (!cmd) return properties
	const copy = structuredClone(properties)
	const patch: PropertyPatch = { set: (cmd.set ?? {}) as Record<string, string | string[]>, remove: cmd.remove ?? [], add: cmd.add ?? {}, drop: cmd.drop ?? {} }
	applyPatch(copy, patch)
	return copy
}

describe('engine edits become widget commands', () => {
	test('an empty patch sends nothing', () => {
		expect(patchCommand('f1', { set: {}, remove: [], add: {}, drop: { 'Repeat Changes': [] } })).toBeNull()
	})

	test('deleting one repetition adds a pause item, and drops its change, as list edits', () => {
		const [cmd] = editCommands('f1', 'Calendar/Entries/Work.md', deleteOccurrence(work, occurrenceOn('2026-12-09')))
		expect(cmd).toEqual({ t: 'set-properties', fileId: 'f1', add: { 'Repeat Pauses': ['2026-12-09'] }, drop: { 'Repeat Changes': ['2026-12-09 08:00-13:00'] } })
		const after = applyCommand(work, cmd as never)
		expect(after['Repeat Pauses']).toEqual(['2026-12-03', '2026-12-09'])
		expect(after['Repeat Changes']).toBeUndefined()
	})

	test('moving only this one adds a change entry and never sets the whole list', () => {
		const result = moveOccurrence(event, work, 'Work', occurrenceOn('2026-12-10'), { start: '2026-12-10', startMinutes: 9 * 60, end: '2026-12-10', endMinutes: 12 * 60 }, 'one')
		const [cmd] = editCommands('f1', 'Calendar/Entries/Work.md', result)
		expect(cmd).toEqual({ t: 'set-properties', fileId: 'f1', add: { 'Repeat Changes': ['2026-12-10 09:00-12:00'] } })
	})

	test('splitting off sends the new note FIRST, beside the event, then the pause', () => {
		const cmds = editCommands('f1', 'Calendar/Entries/Work.md', splitOff(event, work, 'Work', occurrenceOn('2026-12-16')))
		expect(cmds.map((c) => c.t)).toEqual(['add-note', 'set-properties'])
		const create = cmds[0] as Extract<(typeof cmds)[0], { t: 'add-note' }>
		expect(create.folder).toBe('Calendar/Entries')
		expect('name' in create && create.name).toBe('Work 2026-12-16')
		expect(create.properties).toMatchObject({ Start: '2026-12-16T08:00', End: '2026-12-16T15:00', 'Repeat Of': '[[Work]]', Calendar: 'Work' })
		expect(create.properties).not.toHaveProperty('Repeat')
	})

	test('"this and the following" sets Repeat Until and copies the later pauses and changes', () => {
		const result = moveOccurrence(event, work, 'Work', occurrenceOn('2026-12-08'), { start: '2026-12-08', startMinutes: 9 * 60, end: '2026-12-08', endMinutes: 16 * 60 }, 'following')
		const cmds = editCommands('f1', 'Calendar/Entries/Work.md', result, expectFor(work, result.patch))
		const set = cmds[1] as Extract<(typeof cmds)[1], { t: 'set-properties' }>
		expect(set.set).toEqual({ 'Repeat Until': '2026-12-07' })
		expect(set.expect).toEqual({ 'Repeat Until': null })
		expect(set.drop).toEqual({ 'Repeat Changes': ['2026-12-09 08:00-13:00'] })
	})

	test('expect carries what this phone saw of each set or removed property, null when absent', () => {
		const patch: PropertyPatch = { set: { start: 'x', Title: 'y' }, remove: ['End'], add: { 'Repeat Pauses': ['z'] }, drop: {} }
		expect(expectFor(work, patch)).toEqual({ start: '2026-12-01T08:00', Title: null, End: '2026-12-01T15:00' })
	})

	test('the folder of a path', () => {
		expect(folderOfPath('Calendar/Entries/Work.md')).toBe('Calendar/Entries')
		expect(folderOfPath('Work.md')).toBe('')
	})
})
