import { describe, expect, mock, test } from 'bun:test'
import { DEFAULT_NAMES, deleteOccurrence, expand, moveOccurrence, propertyNames, readEvent, readEventIn, splitOff } from '@oxidian/calendar'
import { renameKeys } from '../migrate/plan'
import { fakeVault, obsidianStandIns } from './fake-vault'

mock.module('obsidian', () => ({ ...obsidianStandIns, Notice: class {} }))

const { applyEdit, createEventNote, editFrontmatter, nothingToUndo, noteTextAt, PartlyRun, patchNote, renameNote, restoreNote, restoreNotes, takenIn, trashNote, undoAll, undoCreate } = await import('./apply')
import type { Outcome, Refusal, Undo } from './apply'

/** Runs an undo that must be done, handing back its redo. */
async function done(undo: Undo): Promise<Undo> {
	const outcome = await undo.run()
	if (outcome.kind !== 'done') throw new Error(`Refused: ${outcome.refusal.reason}`)
	return outcome.redo
}

/** Runs an undo that must refuse, handing back why. */
async function refusal(undo: Undo): Promise<Refusal> {
	const outcome = await undo.run()
	if (outcome.kind !== 'refused') throw new Error('It ran.')
	return outcome.refusal
}

/** "This and the following" from Tue 2026-12-22, moved to 17:00, as a drag makes it. */
const followingFrom22 = (gym: Record<string, unknown>) => {
	const event = readEvent(gym, 'Gym')!
	const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
	return moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
}

const gym = {
	Start: '2026-12-15T18:00',
	End: '2026-12-15T19:00',
	Repeat: 'Every week on Tue and Thu',
	'Repeat Pauses': ['2027-02-10'],
	Other: 'kept'
}

/** Pauses Gym on Thu 2026-12-17, as the views' delete does. */
const pause17 = (properties: Record<string, unknown>) => deleteOccurrence(properties, expand(readEvent(properties, 'Gym')!, '2026-12-17', '2026-12-17', 'UTC')[0]).patch

describe('writing event notes', () => {
	test('a patch and its undo: the note is exactly as before', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter!['Repeat Pauses']).toEqual(['2027-02-10', '2026-12-17'])
		await done(undo)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
		expect(Object.keys(vault.files.get('Calendar/Gym.md')!.frontmatter!)).toEqual(Object.keys(gym))
	})

	test('"this and the following" makes the new note beside the old one; undo trashes it and restores the old', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const applied = await applyEdit(vault.app, file as never, followingFrom22(gym), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22.md')
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter!['Repeat Until']).toBe('2026-12-21')
		const created = vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter
		expect(created).toMatchObject({ Start: '2026-12-22T17:00', End: '2026-12-22T18:00', 'Repeat Of': '[[Gym]]', 'Repeat Pauses': ['2027-02-10'], Other: 'kept' })
		await done(applied.undo)
		expect(vault.trash).toEqual(['Calendar/Gym 2026-12-22.md'])
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
	})

	test('a split another device already made (Repeat Of this note, same Start day) is reused, and never trashed by undo', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const theirs = { Start: '2026-12-22T17:00', 'Repeat Of': '[[Gym]]' }
		vault.add('Calendar/gym 2026-12-22.md', structuredClone(theirs))
		const applied = await applyEdit(vault.app, file as never, followingFrom22(gym), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/gym 2026-12-22.md')
		expect(vault.files.get('Calendar/gym 2026-12-22.md')!.frontmatter).toEqual(theirs)
		expect(vault.files.has('Calendar/Gym 2026-12-22 2.md')).toBe(false)
		await done(applied.undo)
		expect(vault.trash).toEqual([])
	})

	test('a note at the name without Repeat Of is NOT reused: the split takes the next free name', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		vault.add('Calendar/gym 2026-12-22.md', { Start: '2026-12-22T17:00' })
		const applied = await applyEdit(vault.app, file as never, followingFrom22(gym), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22 2.md')
		expect(vault.files.get('Calendar/gym 2026-12-22.md')!.frontmatter).toEqual({ Start: '2026-12-22T17:00' })
		expect(vault.files.get('Calendar/Gym 2026-12-22 2.md')!.frontmatter).toMatchObject({ Start: '2026-12-22T17:00', 'Repeat Of': '[[Gym]]', Title: 'Gym' })
		await done(applied.undo)
		expect(vault.trash).toEqual(['Calendar/Gym 2026-12-22 2.md'])
		expect(vault.files.has('Calendar/gym 2026-12-22.md')).toBe(true)
	})

	test('an unrelated one-off "Gym 2026-12-17" (quick add of a second Gym) is left alone; the series continues in a new note', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const oneOff = { Start: '2026-12-17T07:00', End: '2026-12-17T08:00' }
		vault.add('Calendar/Gym 2026-12-17.md', structuredClone(oneOff))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const result = moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-17', startMinutes: 19 * 60, end: '2026-12-17', endMinutes: 20 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-17 2.md')
		expect(vault.files.get('Calendar/Gym 2026-12-17.md')!.frontmatter).toEqual(oneOff)
		const continued = readEvent(vault.files.get('Calendar/Gym 2026-12-17 2.md')!.frontmatter!, 'Gym 2026-12-17 2')!
		expect(continued.title).toBe('Gym')
		expect(expand(continued, '2026-12-17', '2026-12-24', 'UTC').map((o) => `${o.start} ${o.startMinutes}`)).toEqual(['2026-12-17 1140', '2026-12-22 1140', '2026-12-24 1140'])
	})

	test('a split of another series, or on another day, at the name is not reused either', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		vault.add('Calendar/Swim.md', { Start: '2026-12-15T07:00' })
		vault.add('Calendar/Gym 2026-12-22.md', { Start: '2026-12-22T17:00', 'Repeat Of': '[[Swim]]' })
		vault.add('Calendar/Gym 2026-12-22 2.md', { Start: '2026-12-29T17:00', 'Repeat Of': '[[Gym]]' })
		const applied = await applyEdit(vault.app, file as never, followingFrom22(gym), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22 3.md')
	})

	test("the event's own note is never reused, even when the split would carry its name", async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		vault.add('Calendar/Gym.md', { Start: '2026-12-01T18:00' })
		// A "following" series made earlier: named like a split, and its Repeat Of names Gym.
		const series = { ...structuredClone(gym), Start: '2026-12-22T18:00', End: '2026-12-22T19:00', Title: 'Gym', 'Repeat Of': '[[Gym]]' }
		const file = vault.add('Calendar/Gym 2026-12-22.md', structuredClone(series))
		const event = readEvent(series, 'Gym 2026-12-22')!
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const applied = await applyEdit(vault.app, file as never, splitOff(event, series, 'Gym 2026-12-22', occurrence), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22 2.md')
		expect(vault.files.get('Calendar/Gym 2026-12-22 2.md')!.frontmatter).toMatchObject({ 'Repeat Of': '[[Gym 2026-12-22]]', Title: 'Gym' })
	})

	test('undo puts back only what the patch changed: a property changed meanwhile survives', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'one').patch, DEFAULT_NAMES)
		const frontmatter = vault.files.get('Calendar/Gym.md')!.frontmatter!
		expect(frontmatter['Repeat Changes']).toBeDefined()
		// Meanwhile: the phone adds a location, and the person edits another property in Obsidian.
		frontmatter.Location = 'Fitness World'
		frontmatter.Other = 'edited'
		await done(undo)
		expect(frontmatter).toEqual({ ...gym, Location: 'Fitness World', Other: 'edited' })
	})

	test('new notes go in their folder, made when missing', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, 'Calendar/Entries', 'Dentist', { Start: '2027-02-03T14:30' }, 'Bring the card.\n')
		expect(made.existed).toBe(false)
		expect(vault.text('Calendar/Entries/Dentist.md')).toBe('---\n{"Start":"2027-02-03T14:30"}\n---\nBring the card.\n')
		expect(takenIn(vault.app, 'Calendar/Entries')('dentist')).toBe(true)
		expect(takenIn(vault.app, 'Calendar/Entries')('Gym')).toBe(false)
	})

	test('a deleted one-off comes back with its text', async () => {
		const vault = fakeVault()
		const file = vault.add('Dentist.md', { Start: '2027-02-03' }, 'Notes\n')
		const text = vault.text('Dentist.md')
		const undo = await trashNote(vault.app, file as never)
		expect(vault.files.has('Dentist.md')).toBe(false)
		await done(undo)
		expect(vault.text('Dentist.md')).toBe(text)
	})

	test('redo: a delete undone and redone is trashed again, and undoes again', async () => {
		const vault = fakeVault()
		const file = vault.add('Dentist.md', { Start: '2027-02-03' }, 'Notes\n')
		const text = vault.text('Dentist.md')
		const redo = await done(await trashNote(vault.app, file as never))
		const undoAgain = await done(redo)
		expect(vault.files.has('Dentist.md')).toBe(false)
		expect(vault.trash).toEqual(['Dentist.md', 'Dentist.md'])
		await done(undoAgain)
		expect(vault.text('Dentist.md')).toBe(text)
	})

	test('redo: a patch undone and redone is the patched note again; redo only touches what the patch changed', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		const patched = structuredClone(vault.files.get('Calendar/Gym.md')!.frontmatter)
		const redo = await done(undo)
		// Something else changes another property in between; redo leaves it.
		vault.files.get('Calendar/Gym.md')!.frontmatter!.Other = 'changed since'
		const undoAgain = await done(redo)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual({ ...patched, Other: 'changed since' })
		await done(undoAgain)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual({ ...gym, Other: 'changed since' })
	})

	test('redo: "this and the following" undone and redone writes the new note back and the patch again', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const applied = await applyEdit(vault.app, file as never, followingFrom22(gym), DEFAULT_NAMES)
		const made = structuredClone(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter)
		const redo = await done(applied.undo)
		expect(vault.files.has('Calendar/Gym 2026-12-22.md')).toBe(false)
		const undoAgain = await done(redo)
		expect(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter).toEqual(made)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter!['Repeat Until']).toBe('2026-12-21')
		await done(undoAgain)
		expect(vault.files.has('Calendar/Gym 2026-12-22.md')).toBe(false)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
	})
})

describe('an undo never writes an old snapshot over what changed since', () => {
	test('a pause synced from the phone since stays: only the pause this write added goes (P5), and redo puts it back', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		const pauses = () => vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses']
		;(pauses() as string[]).push('2026-12-24')
		const redo = await done(undo)
		expect(pauses()).toEqual(['2027-02-10', '2026-12-24'])
		await done(redo)
		expect(pauses()).toEqual(['2027-02-10', '2026-12-17', '2026-12-24'])
	})

	test('a list the write made from nothing keeps what was added to it since', async () => {
		const vault = fakeVault()
		const { 'Repeat Pauses': _, ...unpaused } = gym
		const file = vault.add('Gym.md', structuredClone(unpaused))
		const undo = await patchNote(vault.app, file as never, pause17(unpaused), DEFAULT_NAMES)
		;(vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses'] as string[]).push('2026-12-24')
		await done(undo)
		expect(vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses']).toEqual(['2026-12-24'])
	})

	test('a value changed since (the phone moved Gym again) refuses, and the note is left exactly as it is', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-15', '2026-12-15', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-15', startMinutes: 17 * 60, end: '2026-12-15', endMinutes: 18 * 60 }, 'all').patch, DEFAULT_NAMES)
		vault.files.get('Gym.md')!.frontmatter!.Start = '2026-12-15T16:00'
		const phone = structuredClone(vault.files.get('Gym.md')!.frontmatter)
		expect(await undo.check()).toEqual({ reason: 'Gym changed since, so it was left as it is.', retry: false })
		expect(await refusal(undo)).toEqual({ reason: 'Gym changed since, so it was left as it is.', retry: false })
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual(phone)
	})

	test('a pause the write added and the phone took out since refuses, rather than fight the phone', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses'] = ['2027-02-10']
		expect((await refusal(undo)).retry).toBe(false)
	})

	test('undoing a handwriting save refuses when a day changed since, and touches no day (P4)', async () => {
		const vault = fakeVault()
		vault.addFolder('Ink')
		vault.add('Ink/2026-12-16.md', null, 'desk stroke 1 + desk stroke 2')
		vault.add('Ink/2026-12-17.md', null, 'a new day')
		const undo = restoreNotes(vault.app, [
			{ path: 'Ink/2026-12-16.md', before: 'desk stroke 1', after: 'desk stroke 1 + desk stroke 2' },
			{ path: 'Ink/2026-12-17.md', before: null, after: 'a new day' }
		])
		// Later, the phone's stroke syncs in (merged, as `resolveChange` does).
		vault.files.get('Ink/2026-12-16.md')!.body = 'desk stroke 1 + desk stroke 2 + PHONE stroke'
		expect(await refusal(undo)).toEqual({ reason: '2026-12-16 changed since, so it was left as it is.', retry: false })
		expect(vault.text('Ink/2026-12-16.md')).toBe('desk stroke 1 + desk stroke 2 + PHONE stroke')
		// Checked before any part runs: the other day was not trashed and made again.
		expect(vault.trash).toEqual([])
	})

	test('a note added and then edited is not trashed by the undo of adding it', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30' }, '')
		const undo = await undoCreate(vault.app, made.file)
		vault.files.get('Dentist.md')!.body = 'Bring the card.\n'
		expect((await refusal(undo)).reason).toBe('Dentist changed since, so it was left as it is.')
		expect(vault.files.has('Dentist.md')).toBe(true)
	})

	test('a note added, edited and the edit undone IS trashed: undoing a removal puts the property back where it stood', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30', End: '2027-02-03T15:30', Location: 'Main St 1' }, 'Notes\n')
		const undoAdd = await undoCreate(vault.app, made.file)
		const undoEdit = await patchNote(vault.app, made.file, { set: {}, remove: ['End'], add: {}, drop: {} }, DEFAULT_NAMES)
		await done(undoEdit)
		expect(Object.keys(vault.files.get('Dentist.md')!.frontmatter!)).toEqual(['Start', 'End', 'Location'])
		await done(undoAdd)
		expect(vault.files.has('Dentist.md')).toBe(false)
	})

	test('a note whose properties were only put in another order since (the Properties panel) is still the note as made', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30', End: '2027-02-03T15:30' }, 'Notes\n')
		const undoAdd = await undoCreate(vault.app, made.file)
		vault.files.get('Dentist.md')!.frontmatter = { End: '2027-02-03T15:30', Start: '2027-02-03T14:30' }
		await done(undoAdd)
		expect(vault.files.has('Dentist.md')).toBe(false)
	})

	test('an undone rename of properties (Convert calendar properties) keeps every property in its place', async () => {
		const vault = fakeVault()
		const file = vault.add('Trip.md', { a: 1, 'Start Date': '2027-03-01', b: 2, 'End Date': '2027-03-04' })
		const renames = [
			{ from: 'Start Date', to: 'Start' },
			{ from: 'End Date', to: 'End' }
		]
		const undo = await editFrontmatter(vault.app, file as never, (frontmatter) => renameKeys(frontmatter, renames))
		const keys = () => Object.keys(vault.files.get('Trip.md')!.frontmatter!)
		expect(keys()).toEqual(['a', 'Start', 'b', 'End'])
		const redo = await done(undo)
		expect(keys()).toEqual(['a', 'Start Date', 'b', 'End Date'])
		await done(redo)
		expect(keys()).toEqual(['a', 'Start', 'b', 'End'])
	})

	test('a property the person moved since stays where they put it: only what the undo brings back is placed', async () => {
		const vault = fakeVault()
		const file = vault.add('Trip.md', { a: 1, 'Start Date': '2027-03-01', b: 2 })
		const undo = await editFrontmatter(vault.app, file as never, (frontmatter) => renameKeys(frontmatter, [{ from: 'Start Date', to: 'Start' }]))
		vault.files.get('Trip.md')!.frontmatter = { b: 2, a: 1, Start: '2027-03-01' }
		await done(undo)
		expect(Object.keys(vault.files.get('Trip.md')!.frontmatter!)).toEqual(['b', 'a', 'Start Date'])
	})

	test('the base: an option changed since in the Bases toolbar refuses the undo of "Set up calendar base"', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		vault.add('Calendar/Calendar.base', null, 'views: [set up]')
		const undo = restoreNote(vault.app, 'Calendar/Calendar.base', 'views: [set up]', 'views: [before]')
		vault.files.get('Calendar/Calendar.base')!.body = 'views: [set up, toolbar option]'
		expect((await refusal(undo)).reason).toBe('Calendar.base changed since, so it was left as it is.')
		expect(vault.text('Calendar/Calendar.base')).toBe('views: [set up, toolbar option]')
		// Unchanged, it goes back, and its redo writes the setup again.
		vault.files.get('Calendar/Calendar.base')!.body = 'views: [set up]'
		const redo = await done(undo)
		expect(vault.text('Calendar/Calendar.base')).toBe('views: [before]')
		await done(redo)
		expect(vault.text('Calendar/Calendar.base')).toBe('views: [set up]')
	})
})

describe('an undo finds its note by path, not by the object it wrote', () => {
	test('add, delete, undo, undo: the note is gone (P1)', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30' }, '')
		const undoAdd = await undoCreate(vault.app, made.file)
		const undoDelete = await trashNote(vault.app, made.file)
		await done(undoDelete)
		// The premise: undoing the delete made the note again as another object.
		expect(vault.fileAt('Dentist.md')).not.toBe(made.file as never)
		await done(undoAdd)
		expect(vault.files.has('Dentist.md')).toBe(false)
	})

	test('split off, delete the split, undo, undo: the day shows once, from the series (P3)', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const series = { Start: '2026-12-15T18:00', End: '2026-12-15T19:00', Repeat: 'Every week on Tue and Thu' }
		const file = vault.add('Calendar/Gym.md', structuredClone(series))
		const event = readEvent(series, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const applied = await applyEdit(vault.app, file as never, splitOff(event, series, 'Gym', occurrence), DEFAULT_NAMES)
		const split = applied.created!.path
		await done(await trashNote(vault.app, applied.created!))
		await done(applied.undo)
		expect(vault.files.has(split)).toBe(false)
		expect(expand(readEvent(vault.files.get('Calendar/Gym.md')!.frontmatter!, 'Gym')!, '2026-12-17', '2026-12-17', 'UTC')).toHaveLength(1)
	})

	test('a rename recorded before a delete that was undone still names the note back', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00' })
		const undoRename = await renameNote(vault.app, file as never, 'Gym class.md')
		await done(await trashNote(vault.app, vault.fileAt('Gym class.md') as never))
		await done(undoRename)
		expect([...vault.files.keys()]).toEqual(['Gym.md'])
	})

	test('a rename that changed only capitals is named back: the note itself is not in its own way', async () => {
		const vault = fakeVault()
		const file = vault.add('gym.md', { Start: '2026-12-15T18:00' })
		const undo = await renameNote(vault.app, file as never, 'Gym.md')
		await done(undo)
		expect([...vault.files.keys()]).toEqual(['gym.md'])
	})

	test('a property write recorded before a delete that was undone still undoes, on the note made again', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undoPause = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		await done(await trashNote(vault.app, file as never))
		await done(undoPause)
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual(gym)
	})

	test('a property write follows its note when it was only renamed since', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		await vault.rename(file, 'Gym class.md')
		await done(undo)
		expect(vault.files.get('Gym class.md')!.frontmatter).toEqual(gym)
	})
})

describe('a refused undo says why, and whether trying again can help', () => {
	test('a deleted note whose path is taken since is refused, kept for a retry, and comes back once the way is clear (P2)', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2027-02-03' }, 'my notes\n')
		const text = vault.text('Gym.md')
		const undo = await trashNote(vault.app, file as never)
		vault.add('Gym.md', { Start: '2027-05-01' }, 'someone else\n')
		expect(await refusal(undo)).toEqual({ reason: 'a note named Gym is there now. Move or rename it, then try again.', retry: true })
		expect(vault.files.get('Gym.md')!.body).toBe('someone else\n')
		// Another capitalisation is the same name on Windows and macOS.
		vault.remove('Gym.md')
		vault.add('gym.md', { Start: '2027-05-01' }, 'someone else\n')
		expect((await refusal(undo)).retry).toBe(true)
		vault.remove('gym.md')
		await done(undo)
		expect(vault.text('Gym.md')).toBe(text)
	})

	test('a rename back to a name another note has taken since is refused, for a retry', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00' })
		const undo = await renameNote(vault.app, file as never, 'Gym class.md')
		vault.add('Gym.md', {})
		expect((await refusal(undo)).retry).toBe(true)
		expect(vault.files.has('Gym class.md')).toBe(true)
	})

	test('an undo of a note gone since is refused, not reported as done', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		vault.remove('Gym.md')
		expect(await refusal(undo)).toEqual({ reason: 'Gym is no longer there.', retry: false })
	})
})

describe('several writes taken back together: all or none', () => {
	/** An undo that passes its check but refuses (or throws) when run, as when a sync lands in between. */
	const failsWhenRun = (how: 'refuse' | 'throw'): Undo => ({
		check: async () => null,
		run: async (): Promise<Outcome> => {
			if (how === 'throw') throw new Error('Disk full.')
			return { kind: 'refused', refusal: { reason: 'it moved', retry: false } }
		}
	})

	test('a part that refuses when run has the parts already run put back', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undoPatch = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		const patched = structuredClone(vault.files.get('Gym.md')!.frontmatter)
		// Written first, so undone last: the patch is undone, then the second part refuses.
		const outcome = await undoAll([failsWhenRun('refuse'), undoPatch]).run()
		expect(outcome.kind).toBe('refused')
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual(patched)
	})

	test('a part that fails when run has the parts already run put back, and the failure goes on up', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undoPatch = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		const patched = structuredClone(vault.files.get('Gym.md')!.frontmatter)
		await expect(undoAll([failsWhenRun('throw'), undoPatch]).run()).rejects.toThrow('Disk full.')
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual(patched)
	})

	test('a handwriting save whose second day cannot be written has its first day put back (and stays undoable)', async () => {
		const vault = fakeVault()
		vault.addFolder('Ink')
		vault.add('Ink/2026-12-16.md', null, 'new 16')
		vault.add('Ink/2026-12-17.md', null, 'new 17')
		const undo = restoreNotes(vault.app, [
			{ path: 'Ink/2026-12-16.md', before: 'old 16', after: 'new 16' },
			{ path: 'Ink/2026-12-17.md', before: 'old 17', after: 'new 17' }
		])
		vault.failWrites('Ink/2026-12-16.md')
		await expect(undo.run()).rejects.toThrow('Disk full.')
		expect([vault.text('Ink/2026-12-16.md'), vault.text('Ink/2026-12-17.md')]).toEqual(['new 16', 'new 17'])
		expect(await undo.check()).toBeNull()
	})
})

describe('writing through the property lists', () => {
	// A note kept in Calendar Bases' names, read with `Start Date` and `End Date` listed first.
	const names = propertyNames({ start: ['Start Date'], end: ['End Date'], repeat: ['Recurrence', 'Repeat'], location: ['Place'] })
	const basesGym = {
		'Start Date': '2026-12-15T18:00',
		'End Date': '2026-12-15T19:00',
		Recurrence: 'Every week on Tue and Thu',
		Other: 'kept'
	}
	/** The engine's input: the note read through the lists (what an entry carries). */
	const read = (properties: Record<string, unknown>, name: string) => readEventIn(properties, name, names)!

	test('a move written in standard names lands on Start Date and End Date; undo restores the note exactly', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(basesGym))
		const { event, canonical } = read(basesGym, 'Gym')
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-18', startMinutes: 17 * 60, end: '2026-12-18', endMinutes: 18 * 60 }, 'all')
		// The premise: the engine's patch is in the standard names, so only the write can put it in the note's.
		expect(Object.keys(result.patch.set)).toEqual(['Start', 'End', 'Repeat'])
		const undo = await patchNote(vault.app, file as never, result.patch, names)
		const frontmatter = vault.files.get('Calendar/Gym.md')!.frontmatter
		expect(frontmatter).toEqual({ 'Start Date': '2026-12-16T17:00', 'End Date': '2026-12-16T18:00', Recurrence: 'Every week on Wed and Fri', Other: 'kept' })
		await done(undo)
		expect(frontmatter).toEqual(basesGym)
		expect(Object.keys(frontmatter!)).toEqual(Object.keys(basesGym))
	})

	test("a field the note lacks goes to the list's first name; a changed one to the note's own", async () => {
		const vault = fakeVault()
		const file = vault.add('Dentist.md', { 'Start Date': '2027-02-03T14:30', Repeat: 'Every year' })
		const undo = await patchNote(vault.app, file as never, { set: { Repeat: 'Every month', Location: 'Main St 1', 'Location Coordinates': '55.6, 12.5' }, remove: [], add: {}, drop: {} }, names)
		const frontmatter = vault.files.get('Dentist.md')!.frontmatter
		// `Repeat` is the note's own key (a lower-listed name), so it stays there; Location has none: `Place`.
		expect(frontmatter).toEqual({ 'Start Date': '2027-02-03T14:30', Repeat: 'Every month', Place: 'Main St 1', 'Place Coordinates': '55.6, 12.5' })
		await done(undo)
		expect(frontmatter).toEqual({ 'Start Date': '2027-02-03T14:30', Repeat: 'Every year' })
	})

	test('removing a field removes every name it is read from, so an older value never comes back', async () => {
		const vault = fakeVault()
		const file = vault.add('Trip.md', { 'Start Date': '2027-03-01', 'End Date': '2027-03-04', End: '2027-03-02' })
		const undo = await patchNote(vault.app, file as never, { set: {}, remove: ['End'], add: {}, drop: {} }, names)
		const frontmatter = vault.files.get('Trip.md')!.frontmatter!
		expect(frontmatter).toEqual({ 'Start Date': '2027-03-01' })
		expect(read(frontmatter, 'Trip').event.length).toBe(1)
		await done(undo)
		expect(frontmatter).toEqual({ 'Start Date': '2027-03-01', 'End Date': '2027-03-04', End: '2027-03-02' })
	})

	test("a list patch (a pause) is added to the note's own list", async () => {
		const vault = fakeVault()
		const note = { ...structuredClone(basesGym), 'Repeat Pauses': ['2027-02-10'] }
		const file = vault.add('Gym.md', note)
		const { event, canonical } = read(note, 'Gym')
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		await patchNote(vault.app, file as never, deleteOccurrence(canonical.properties, occurrence).patch, names)
		expect(vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses']).toEqual(['2027-02-10', '2026-12-17'])
	})

	test('"this and the following" makes the new note in the old note\'s names', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(basesGym))
		const { event, canonical } = read(basesGym, 'Gym')
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, names)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toMatchObject({ 'Start Date': '2026-12-15T18:00', 'Repeat Until': '2026-12-21' })
		const created = vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter
		expect(created).toMatchObject({ 'Start Date': '2026-12-22T17:00', 'End Date': '2026-12-22T18:00', Recurrence: 'Every week on Tue and Thu', 'Repeat Of': '[[Gym]]', Other: 'kept' })
		expect(Object.keys(created!)).not.toContain('Start')
		expect(applied.written).toEqual(created)
		await done(applied.undo)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(basesGym)
	})

	test('a split another device made in these names is recognised and reused', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(basesGym))
		const theirs = { 'Start Date': '2026-12-22T17:00', 'Repeat Of': '[[Gym]]' }
		vault.add('Calendar/Gym 2026-12-22.md', structuredClone(theirs))
		const { event, canonical } = read(basesGym, 'Gym')
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, names)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22.md')
		expect(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter).toEqual(theirs)
	})
})

describe('putting whole notes back (a saved handwriting page)', () => {
	test('undo removes a note the save made, rewrites one it changed, and redo puts the save back', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		vault.addFolder('Calendar/Ink')
		vault.add('Calendar/Ink/2026-12-16.md', null, 'new writing')
		vault.add('Calendar/Ink/2026-12-17.md', null, 'a new day')
		const undo = restoreNotes(vault.app, [
			{ path: 'Calendar/Ink/2026-12-16.md', before: 'old writing', after: 'new writing' },
			{ path: 'Calendar/Ink/2026-12-17.md', before: null, after: 'a new day' }
		])

		const redo = await done(undo)
		expect(await noteTextAt(vault.app, 'Calendar/Ink/2026-12-16.md')).toBe('old writing')
		expect(vault.files.has('Calendar/Ink/2026-12-17.md')).toBe(false)
		expect(vault.trash).toEqual(['Calendar/Ink/2026-12-17.md'])

		const undoAgain = await done(redo)
		expect(vault.text('Calendar/Ink/2026-12-16.md')).toBe('new writing')
		expect(vault.text('Calendar/Ink/2026-12-17.md')).toBe('a new day')
		await done(undoAgain)
		expect(vault.text('Calendar/Ink/2026-12-16.md')).toBe('old writing')
	})

	test('a day the save emptied (its note trashed) comes back on undo, folder and all', async () => {
		const vault = fakeVault()
		await done(restoreNotes(vault.app, [{ path: 'Calendar/Ink/2026-12-18.md', before: 'erased writing', after: null }]))
		expect(vault.text('Calendar/Ink/2026-12-18.md')).toBe('erased writing')
	})
})

describe('a list item the write took out comes back only while the list gained nothing else', () => {
	/** Where Gym's repetition of Thu 2026-12-17 shows now, by its start day: once, unless an undo doubled it. */
	const seventeenths = (frontmatter: Record<string, unknown>) =>
		expand(readEvent(frontmatter, 'Gym')!, '2026-12-14', '2026-12-31', 'UTC')
			.filter((occurrence) => occurrence.original === '2026-12-17')
			.map((occurrence) => occurrence.start)

	/** The 17th's own slot, and the 19th at the same hour. */
	const at17 = { start: '2026-12-17', startMinutes: 18 * 60, end: '2026-12-17', endMinutes: 19 * 60 }
	const at19 = { start: '2026-12-19', startMinutes: 18 * 60, end: '2026-12-19', endMinutes: 19 * 60 }

	/** Gym with its 17th moved to the 19th, dragged back to its own slot: the write takes the change out. */
	async function draggedBack() {
		const vault = fakeVault()
		const moved = { ...structuredClone(gym), 'Repeat Changes': ['2026-12-17 moved to 2026-12-19'] }
		const file = vault.add('Gym.md', structuredClone(moved))
		const event = readEvent(moved, 'Gym')!
		const occurrence = expand(event, '2026-12-19', '2026-12-19', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, moveOccurrence(event, moved, 'Gym', occurrence, at17, 'one').patch, DEFAULT_NAMES)
		const frontmatter = () => vault.files.get('Gym.md')!.frontmatter!
		// The premise: the repetition dragged was the 17th's, and the write took its entry out.
		expect(occurrence.original).toBe('2026-12-17')
		expect(frontmatter()['Repeat Changes']).toBeUndefined()
		return { undo, frontmatter }
	}

	test('R1: the phone moved the same day elsewhere since: the undo refuses, and the day shows once', async () => {
		const { undo, frontmatter } = await draggedBack()
		frontmatter()['Repeat Changes'] = ['2026-12-17 moved to 2026-12-20']
		expect(await refusal(undo)).toEqual({ reason: 'Gym changed since, so it was left as it is.', retry: false })
		expect(frontmatter()['Repeat Changes']).toEqual(['2026-12-17 moved to 2026-12-20'])
		expect(seventeenths(frontmatter())).toEqual(['2026-12-20'])
	})

	test('R1b: a drag undone, then the phone moved that day elsewhere: the redo refuses, and the day shows once', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const frontmatter = () => vault.files.get('Gym.md')!.frontmatter!
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const redo = await done(await patchNote(vault.app, file as never, moveOccurrence(event, gym, 'Gym', occurrence, at19, 'one').patch, DEFAULT_NAMES))
		expect(frontmatter()['Repeat Changes']).toBeUndefined()
		frontmatter()['Repeat Changes'] = ['2026-12-17 moved to 2026-12-20']
		expect((await refusal(redo)).reason).toBe('Gym changed since, so it was left as it is.')
		expect(seventeenths(frontmatter())).toEqual(['2026-12-20'])
	})

	test('an item the write took out that is back already (the phone made the same move) is not added twice', async () => {
		const { undo, frontmatter } = await draggedBack()
		frontmatter()['Repeat Changes'] = ['2026-12-17 moved to 2026-12-19']
		await done(undo)
		expect(frontmatter()['Repeat Changes']).toEqual(['2026-12-17 moved to 2026-12-19'])
		expect(seventeenths(frontmatter())).toEqual(['2026-12-19'])
	})

	test('a list the write made, put in another order since, goes whole: no empty list is left behind', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00' })
		const undo = await editFrontmatter(vault.app, file as never, (frontmatter) => {
			frontmatter.Reminders = ['1 day before', '10 minutes before']
		})
		// Reordered in the Properties panel: the list is no longer exactly as written, so it goes item by item.
		vault.files.get('Gym.md')!.frontmatter!.Reminders = ['10 minutes before', '1 day before']
		await done(undo)
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual({ Start: '2026-12-15T18:00' })
	})
})

describe('a sync landing between the check and the write is seen inside the write', () => {
	test('a whole-note undo compares again as it writes, and refuses (the base)', async () => {
		const vault = fakeVault()
		const path = 'Calendar/Calendar.base'
		vault.addFolder('Calendar')
		vault.add(path, null, 'views: [set up]')
		const undo = restoreNote(vault.app, path, 'views: [set up]', 'views: [before]')
		vault.syncBeforeWrite(path, (note) => {
			note.body = 'views: [set up, toolbar option]'
		})
		expect(await refusal(undo)).toEqual({ reason: 'Calendar.base changed since, so it was left as it is.', retry: false })
		expect(vault.text(path)).toBe('views: [set up, toolbar option]')
	})

	test('a property undo plans again on the note as it writes, and refuses', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		// The phone's pauses: ours taken out, another put in.
		vault.syncBeforeWrite('Gym.md', (note) => {
			note.frontmatter!['Repeat Pauses'] = ['2026-12-24']
		})
		expect((await refusal(undo)).reason).toBe('Gym changed since, so it was left as it is.')
		expect(vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses']).toEqual(['2026-12-24'])
	})
})

describe('an undo follows the note it wrote, not whatever took its name', () => {
	test('a note at the old name since is another note: the undo goes to the renamed original', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', structuredClone(gym))
		const undo = await patchNote(vault.app, file as never, pause17(gym), DEFAULT_NAMES)
		const patched = structuredClone(vault.files.get('Gym.md')!.frontmatter)
		await vault.rename(file, 'Gym class.md')
		// A copy made at the old name (as a duplicate would be), holding exactly what the write left.
		vault.add('Gym.md', structuredClone(patched))
		await done(undo)
		expect(vault.files.get('Gym class.md')!.frontmatter).toEqual(gym)
		expect(vault.files.get('Gym.md')!.frontmatter).toEqual(patched)
	})

	test('a renamed note deleted elsewhere and another made at its name: the rename is not undone on that one', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00' })
		const undo = await renameNote(vault.app, file as never, 'Gym class.md')
		// Deleted in the file explorer, not through the calendar, and a new note made at the name.
		vault.remove('Gym class.md')
		vault.add('Gym class.md', {}, 'someone else\n')
		expect(await refusal(undo)).toEqual({ reason: 'Gym class is no longer there.', retry: false })
		expect([...vault.files.keys()]).toEqual(['Gym class.md'])
	})

	test('a renamed note renamed again since is not named back by the first rename', async () => {
		const vault = fakeVault()
		const file = vault.add('Gym.md', { Start: '2026-12-15T18:00' })
		const undo = await renameNote(vault.app, file as never, 'Gym class.md')
		await vault.rename(file, 'Gym evening.md')
		expect((await refusal(undo)).reason).toBe('Gym class is no longer there.')
		expect([...vault.files.keys()]).toEqual(['Gym evening.md'])
	})

	test('add, edit, Ctrl+Z, Ctrl+Z, Ctrl+Y, Ctrl+Y: the edit is redone on the note the redo made again', async () => {
		const vault = fakeVault()
		const made = await createEventNote(vault.app, '', 'Dentist', { Start: '2027-02-03T14:30' }, '')
		const undoAdd = await undoCreate(vault.app, made.file)
		const undoEdit = await patchNote(vault.app, made.file, { set: { Location: 'Main St 1' }, remove: [], add: {}, drop: {} }, DEFAULT_NAMES)
		const redoEdit = await done(undoEdit)
		const redoAdd = await done(undoAdd)
		await done(redoAdd)
		// The premise: the redo made the note again as another object.
		expect(vault.fileAt('Dentist.md')).not.toBe(made.file as never)
		await done(redoEdit)
		expect(vault.files.get('Dentist.md')!.frontmatter).toEqual({ Start: '2027-02-03T14:30', Location: 'Main St 1' })
	})
})

describe('a combined undo: refusals, and a part that cannot be put back', () => {
	/** An undo whose check refuses as given. */
	const refusing = (refusal: Refusal): Undo => ({ check: async () => refusal, run: async (): Promise<Outcome> => ({ kind: 'refused', refusal }) })
	const changed: Refusal = { reason: 'Gym class changed since, so it was left as it is.', retry: false }
	const taken: Refusal = { reason: 'a note named Gym is there now. Move or rename it, then try again.', retry: true }

	test('a refusal no retry can mend outranks one the person can clear, whichever part it is in', async () => {
		expect(await undoAll([refusing(changed), refusing(taken)]).check()).toEqual(changed)
		expect(await undoAll([refusing(taken), refusing(changed)]).check()).toEqual(changed)
		expect(await undoAll([refusing(taken), nothingToUndo]).check()).toEqual(taken)
	})

	test('a part that cannot be put back leaves only that part undone, names it, and every other part is put back', async () => {
		const vault = fakeVault()
		const undoGym = await patchNote(vault.app, vault.add('Gym.md', structuredClone(gym)) as never, pause17(gym), DEFAULT_NAMES)
		// A value, not a list: put back once, it no longer holds what its undo left, so running it again refuses.
		const undoSwim = await patchNote(vault.app, vault.add('Swim.md', { Start: '2026-12-15T07:00' }) as never, { set: { Location: 'Pool' }, remove: [], add: {}, drop: {} }, DEFAULT_NAMES)
		const pauses = () => vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses']
		const swim = () => vault.files.get('Swim.md')!.frontmatter
		// Written first, so run last: it refuses, after a sync that lands on Gym just as Gym is put back.
		const stopper: Undo = {
			check: async () => null,
			run: async (): Promise<Outcome> => {
				vault.syncBeforeWrite('Gym.md', (note) => {
					note.frontmatter!['Repeat Pauses'] = ['2026-12-24']
				})
				return { kind: 'refused', refusal: { reason: 'it moved', retry: false } }
			}
		}

		const error = await undoAll([stopper, undoGym, undoSwim])
			.run()
			.then(
				() => null,
				(thrown: unknown) => thrown
			)
		if (!(error instanceof PartlyRun)) throw new Error(`Not partly run: ${String(error)}`)
		expect(error.message).toBe('Gym changed since, so it was left as it is.')
		// Swim, put back after Gym could not be, is as the save left it again; Gym stays as the phone left it.
		expect(swim()).toEqual({ Start: '2026-12-15T07:00', Location: 'Pool' })
		expect(pauses()).toEqual(['2026-12-24'])

		// Its redo does Gym's part again, once the phone's change is gone, and only Gym's.
		vault.files.get('Gym.md')!.frontmatter!['Repeat Pauses'] = ['2027-02-10']
		await done(error.redo)
		expect(pauses()).toEqual(['2027-02-10', '2026-12-17'])
		expect(swim()).toEqual({ Start: '2026-12-15T07:00', Location: 'Pool' })
	})

	test('a part whose put-back throws is left undone, and its error is given as a sentence', async () => {
		const state = { value: 'a1' }
		/** A part written first: its undo runs, and its redo cannot write (a full disk). */
		const stuck: Undo = {
			check: async () => null,
			run: async (): Promise<Outcome> => {
				state.value = 'a0'
				return {
					kind: 'done',
					redo: {
						check: async () => null,
						run: async () => {
							throw new Error('ENOSPC: no space left on device')
						}
					}
				}
			}
		}
		const stopper: Undo = { check: async () => null, run: async (): Promise<Outcome> => ({ kind: 'refused', refusal: changed }) }
		const error = await undoAll([stopper, stuck])
			.run()
			.then(
				() => null,
				(thrown: unknown) => thrown
			)
		if (!(error instanceof PartlyRun)) throw new Error(`Not partly run: ${String(error)}`)
		expect([error.message, state.value]).toEqual(['ENOSPC: no space left on device.', 'a0'])
	})
})
