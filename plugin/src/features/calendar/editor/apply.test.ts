import { describe, expect, mock, test } from 'bun:test'
import { DEFAULT_NAMES, deleteOccurrence, expand, moveOccurrence, propertyNames, readEvent, readEventIn, splitOff } from '@oxidian/calendar'

// Obsidian's classes, as plain stand-ins: a file knows its path, name and folder.
class FakeFolder {
	children: unknown[] = []
	constructor(public path: string) {}
}
class FakeFile {
	parent: FakeFolder | null = null
	constructor(public path: string) {}
	get name() {
		return this.path.split('/').pop()!
	}
	get basename() {
		return this.name.replace(/\.md$/, '')
	}
}
mock.module('obsidian', () => ({
	normalizePath: (path: string) => path.replace(/\/+/g, '/').replace(/^\/|\/$/g, ''),
	stringifyYaml: (value: unknown) => `${JSON.stringify(value)}\n`,
	Notice: class {},
	TFile: FakeFile,
	TFolder: FakeFolder
}))

const { applyEdit, createEventNote, noteStateAt, patchNote, restoreNotes, takenIn, trashNote } = await import('./apply')

/** A vault in memory: notes' frontmatter and text, enough of Obsidian's API for apply.ts. */
function fakeApp() {
	const folders = new Map<string, FakeFolder>([['', new FakeFolder('/')]])
	const files = new Map<string, { file: FakeFile; frontmatter: Record<string, unknown>; text: string }>()
	const trash: string[] = []
	const folderFor = (path: string) => {
		const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
		return folders.get(dir) ?? null
	}
	const addFolder = (path: string) => {
		const folder = new FakeFolder(path)
		folders.set(path, folder)
		folderFor(path)?.children.push(folder)
		return folder
	}
	const add = (path: string, frontmatter: Record<string, unknown>, text = '') => {
		const file = new FakeFile(path)
		file.parent = folderFor(path)
		file.parent?.children.push(file)
		files.set(path, { file, frontmatter, text })
		return file
	}
	const remove = (path: string) => {
		const entry = files.get(path)
		if (!entry) return
		files.delete(path)
		const parent = entry.file.parent
		if (parent) parent.children = parent.children.filter((f) => f !== entry.file)
	}
	const app = {
		vault: {
			getRoot: () => folders.get(''),
			getFolderByPath: (path: string) => folders.get(path) ?? null,
			getFileByPath: (path: string) => files.get(path)?.file ?? null,
			getAbstractFileByPath: (path: string) => files.get(path)?.file ?? folders.get(path) ?? null,
			createFolder: async (path: string) => addFolder(path),
			create: async (path: string, text: string) => {
				if (files.has(path)) throw new Error('File already exists.')
				// (The stand-in stringifyYaml writes JSON; text written back by undo is kept as it was.)
				const json = /^---\n(\{[\s\S]*?\})\n---\n/.exec(text)
				return add(path, json ? JSON.parse(json[1]) : {}, text)
			},
			read: async (file: FakeFile) => files.get(file.path)!.text,
			modify: async (file: FakeFile, text: string) => {
				files.get(file.path)!.text = text
			}
		},
		metadataCache: {
			getFileCache: (file: FakeFile) => (files.has(file.path) ? { frontmatter: files.get(file.path)!.frontmatter } : null),
			// Resolves a link by note name, as Obsidian does for a bare `[[Name]]`.
			getFirstLinkpathDest: (link: string) => [...files.values()].find((f) => f.file.basename.toLowerCase() === link.toLowerCase())?.file ?? null
		},
		fileManager: {
			processFrontMatter: async (file: FakeFile, fn: (fm: Record<string, unknown>) => void) => fn(files.get(file.path)!.frontmatter),
			trashFile: async (file: FakeFile) => {
				trash.push(file.path)
				remove(file.path)
			}
		}
	}
	return { app: app as never, add, addFolder, files, trash }
}

describe('writing event notes', () => {
	const gym = {
		Start: '2026-12-15T18:00',
		End: '2026-12-15T19:00',
		Repeat: 'Every week on Tue and Thu',
		'Repeat Pauses': ['2027-02-10'],
		Other: 'kept'
	}

	test('a patch and its undo: the note is exactly as before', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, deleteOccurrence(gym, occurrence).patch, DEFAULT_NAMES)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter['Repeat Pauses']).toEqual(['2027-02-10', '2026-12-17'])
		await undo()
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
		expect(Object.keys(vault.files.get('Calendar/Gym.md')!.frontmatter)).toEqual(Object.keys(gym))
	})

	test('"this and the following" makes the new note beside the old one; undo trashes it and restores the old', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const result = moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22.md')
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter['Repeat Until']).toBe('2026-12-21')
		const created = vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter
		expect(created).toMatchObject({ Start: '2026-12-22T17:00', End: '2026-12-22T18:00', 'Repeat Of': '[[Gym]]', 'Repeat Pauses': ['2027-02-10'], Other: 'kept' })
		await applied.undo()
		expect(vault.trash).toEqual(['Calendar/Gym 2026-12-22.md'])
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
	})

	/** "This and the following" from Tue 2026-12-22, moved to 17:00, as a drag makes it. */
	const followingFrom22 = () => {
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		return moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
	}

	test('a split another device already made (Repeat Of this note, same Start day) is reused, and never trashed by undo', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const theirs = { Start: '2026-12-22T17:00', 'Repeat Of': '[[Gym]]' }
		vault.add('Calendar/gym 2026-12-22.md', structuredClone(theirs))
		const applied = await applyEdit(vault.app, file as never, followingFrom22(), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/gym 2026-12-22.md')
		expect(vault.files.get('Calendar/gym 2026-12-22.md')!.frontmatter).toEqual(theirs)
		expect(vault.files.has('Calendar/Gym 2026-12-22 2.md')).toBe(false)
		await applied.undo()
		expect(vault.trash).toEqual([])
	})

	test('a note at the name without Repeat Of is NOT reused: the split takes the next free name', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		vault.add('Calendar/gym 2026-12-22.md', { Start: '2026-12-22T17:00' })
		const applied = await applyEdit(vault.app, file as never, followingFrom22(), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22 2.md')
		expect(vault.files.get('Calendar/gym 2026-12-22.md')!.frontmatter).toEqual({ Start: '2026-12-22T17:00' })
		expect(vault.files.get('Calendar/Gym 2026-12-22 2.md')!.frontmatter).toMatchObject({ Start: '2026-12-22T17:00', 'Repeat Of': '[[Gym]]', Title: 'Gym' })
		await applied.undo()
		expect(vault.trash).toEqual(['Calendar/Gym 2026-12-22 2.md'])
		expect(vault.files.has('Calendar/gym 2026-12-22.md')).toBe(true)
	})

	test('an unrelated one-off "Gym 2026-12-17" (quick add of a second Gym) is left alone; the series continues in a new note', async () => {
		const vault = fakeApp()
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
		const continued = readEvent(vault.files.get('Calendar/Gym 2026-12-17 2.md')!.frontmatter, 'Gym 2026-12-17 2')!
		expect(continued.title).toBe('Gym')
		expect(expand(continued, '2026-12-17', '2026-12-24', 'UTC').map((o) => `${o.start} ${o.startMinutes}`)).toEqual(['2026-12-17 1140', '2026-12-22 1140', '2026-12-24 1140'])
	})

	test('a split of another series, or on another day, at the name is not reused either', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		vault.add('Calendar/Swim.md', { Start: '2026-12-15T07:00' })
		vault.add('Calendar/Gym 2026-12-22.md', { Start: '2026-12-22T17:00', 'Repeat Of': '[[Swim]]' })
		vault.add('Calendar/Gym 2026-12-22 2.md', { Start: '2026-12-29T17:00', 'Repeat Of': '[[Gym]]' })
		const applied = await applyEdit(vault.app, file as never, followingFrom22(), DEFAULT_NAMES)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22 3.md')
	})

	test('the event\'s own note is never reused, even when the split would carry its name', async () => {
		const vault = fakeApp()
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
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, moveOccurrence(event, gym, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'one').patch, DEFAULT_NAMES)
		const frontmatter = vault.files.get('Calendar/Gym.md')!.frontmatter
		expect(frontmatter['Repeat Changes']).toBeDefined()
		// Meanwhile: the phone adds a location, and the person edits another property in Obsidian.
		frontmatter.Location = 'Fitness World'
		frontmatter.Other = 'edited'
		await undo()
		expect(frontmatter).toEqual({ ...gym, Location: 'Fitness World', Other: 'edited' })
	})

	test('new notes go in their folder, made when missing', async () => {
		const vault = fakeApp()
		const made = await createEventNote(vault.app, 'Calendar/Entries', 'Dentist', { Start: '2027-02-03T14:30' }, 'Bring the card.\n')
		expect(made.existed).toBe(false)
		expect(vault.files.get('Calendar/Entries/Dentist.md')?.text).toBe('---\n{"Start":"2027-02-03T14:30"}\n---\nBring the card.\n')
		expect(takenIn(vault.app, 'Calendar/Entries')('dentist')).toBe(true)
		expect(takenIn(vault.app, 'Calendar/Entries')('Gym')).toBe(false)
	})

	test('a deleted one-off comes back with its text', async () => {
		const vault = fakeApp()
		const file = vault.add('Dentist.md', { Start: '2027-02-03' }, '---\nStart: 2027-02-03\n---\nNotes\n')
		const undo = await trashNote(vault.app, file as never)
		expect(vault.files.has('Dentist.md')).toBe(false)
		await undo()
		expect(vault.files.get('Dentist.md')?.text).toBe('---\nStart: 2027-02-03\n---\nNotes\n')
	})

	test('redo: a delete undone and redone is trashed again, and undoes again', async () => {
		const vault = fakeApp()
		const file = vault.add('Dentist.md', { Start: '2027-02-03' }, '---\nStart: 2027-02-03\n---\nNotes\n')
		const undo = await trashNote(vault.app, file as never)
		const redo = await undo()
		expect(redo).toBeFunction()
		const undoAgain = await redo!()
		expect(vault.files.has('Dentist.md')).toBe(false)
		expect(vault.trash).toEqual(['Dentist.md', 'Dentist.md'])
		await undoAgain!()
		expect(vault.files.get('Dentist.md')?.text).toBe('---\nStart: 2027-02-03\n---\nNotes\n')
	})

	test('redo: a delete cannot be undone, nor redone, when another note has taken its path', async () => {
		const vault = fakeApp()
		const file = vault.add('Dentist.md', { Start: '2027-02-03' }, 'old')
		const undo = await trashNote(vault.app, file as never)
		vault.add('Dentist.md', { Start: '2027-03-01' }, 'new')
		expect(await undo()).toBeUndefined()
		expect(vault.files.get('Dentist.md')?.text).toBe('new')
	})

	test('redo: a patch undone and redone is the patched note again; redo only touches what the patch changed', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const event = readEvent(gym, 'Gym')!
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const undo = await patchNote(vault.app, file as never, deleteOccurrence(gym, occurrence).patch, DEFAULT_NAMES)
		const patched = structuredClone(vault.files.get('Calendar/Gym.md')!.frontmatter)
		const redo = await undo()
		// Something else changes another property in between; redo leaves it.
		vault.files.get('Calendar/Gym.md')!.frontmatter.Other = 'changed since'
		const undoAgain = await redo!()
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual({ ...patched, Other: 'changed since' })
		await undoAgain!()
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual({ ...gym, Other: 'changed since' })
	})

	test('redo: "this and the following" undone and redone writes the new note back and the patch again', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const applied = await applyEdit(vault.app, file as never, followingFrom22(), DEFAULT_NAMES)
		const made = structuredClone(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter)
		const redo = await applied.undo()
		expect(vault.files.has('Calendar/Gym 2026-12-22.md')).toBe(false)
		const undoAgain = await redo!()
		expect(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter).toEqual(made)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter['Repeat Until']).toBe('2026-12-21')
		await undoAgain!()
		expect(vault.files.has('Calendar/Gym 2026-12-22.md')).toBe(false)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
	})
})

describe('writing through the property lists', () => {
	// A note kept in Calendar Bases' names, read with `Start Date` and `End Date` listed first.
	const names = propertyNames({ start: ['Start Date'], end: ['End Date'], repeat: ['Recurrence', 'Repeat'], location: ['Place'] })
	const gym = {
		'Start Date': '2026-12-15T18:00',
		'End Date': '2026-12-15T19:00',
		Recurrence: 'Every week on Tue and Thu',
		Other: 'kept'
	}
	/** The engine's input: the note read through the lists (what an entry carries). */
	const read = (properties: Record<string, unknown>, name: string) => readEventIn(properties, name, names)!

	test('a move written in standard names lands on Start Date and End Date; undo restores the note exactly', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const { event, canonical } = read(gym, 'Gym')
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-18', startMinutes: 17 * 60, end: '2026-12-18', endMinutes: 18 * 60 }, 'all')
		// The premise: the engine's patch is in the standard names, so only the write can put it in the note's.
		expect(Object.keys(result.patch.set)).toEqual(['Start', 'End', 'Repeat'])
		const undo = await patchNote(vault.app, file as never, result.patch, names)
		const frontmatter = vault.files.get('Calendar/Gym.md')!.frontmatter
		expect(frontmatter).toEqual({ 'Start Date': '2026-12-16T17:00', 'End Date': '2026-12-16T18:00', Recurrence: 'Every week on Wed and Fri', Other: 'kept' })
		await undo()
		expect(frontmatter).toEqual(gym)
		expect(Object.keys(frontmatter)).toEqual(Object.keys(gym))
	})

	test('a field the note lacks goes to the list\'s first name; a changed one to the note\'s own', async () => {
		const vault = fakeApp()
		const file = vault.add('Dentist.md', { 'Start Date': '2027-02-03T14:30', Repeat: 'Every year' })
		const undo = await patchNote(vault.app, file as never, { set: { Repeat: 'Every month', Location: 'Main St 1', 'Location Coordinates': '55.6, 12.5' }, remove: [], add: {}, drop: {} }, names)
		const frontmatter = vault.files.get('Dentist.md')!.frontmatter
		// `Repeat` is the note's own key (a lower-listed name), so it stays there; Location has none: `Place`.
		expect(frontmatter).toEqual({ 'Start Date': '2027-02-03T14:30', Repeat: 'Every month', Place: 'Main St 1', 'Place Coordinates': '55.6, 12.5' })
		await undo()
		expect(frontmatter).toEqual({ 'Start Date': '2027-02-03T14:30', Repeat: 'Every year' })
	})

	test('removing a field removes every name it is read from, so an older value never comes back', async () => {
		const vault = fakeApp()
		const file = vault.add('Trip.md', { 'Start Date': '2027-03-01', 'End Date': '2027-03-04', End: '2027-03-02' })
		const undo = await patchNote(vault.app, file as never, { set: {}, remove: ['End'], add: {}, drop: {} }, names)
		const frontmatter = vault.files.get('Trip.md')!.frontmatter
		expect(frontmatter).toEqual({ 'Start Date': '2027-03-01' })
		expect(read(frontmatter, 'Trip').event.length).toBe(1)
		await undo()
		expect(frontmatter).toEqual({ 'Start Date': '2027-03-01', 'End Date': '2027-03-04', End: '2027-03-02' })
	})

	test('a list patch (a pause) is added to the note\'s own list', async () => {
		const vault = fakeApp()
		const note = { ...structuredClone(gym), 'Repeat Pauses': ['2027-02-10'] }
		const file = vault.add('Gym.md', note)
		const { event, canonical } = read(note, 'Gym')
		const occurrence = expand(event, '2026-12-17', '2026-12-17', 'UTC')[0]
		await patchNote(vault.app, file as never, deleteOccurrence(canonical.properties, occurrence).patch, names)
		expect(vault.files.get('Gym.md')!.frontmatter['Repeat Pauses']).toEqual(['2027-02-10', '2026-12-17'])
	})

	test('"this and the following" makes the new note in the old note\'s names', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const { event, canonical } = read(gym, 'Gym')
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, names)
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toMatchObject({ 'Start Date': '2026-12-15T18:00', 'Repeat Until': '2026-12-21' })
		const created = vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter
		expect(created).toMatchObject({ 'Start Date': '2026-12-22T17:00', 'End Date': '2026-12-22T18:00', Recurrence: 'Every week on Tue and Thu', 'Repeat Of': '[[Gym]]', Other: 'kept' })
		expect(Object.keys(created)).not.toContain('Start')
		expect(applied.written).toEqual(created)
		await applied.undo()
		expect(vault.files.get('Calendar/Gym.md')!.frontmatter).toEqual(gym)
	})

	test('a split another device made in these names is recognised and reused', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		const file = vault.add('Calendar/Gym.md', structuredClone(gym))
		const theirs = { 'Start Date': '2026-12-22T17:00', 'Repeat Of': '[[Gym]]' }
		vault.add('Calendar/Gym 2026-12-22.md', structuredClone(theirs))
		const { event, canonical } = read(gym, 'Gym')
		const occurrence = expand(event, '2026-12-22', '2026-12-22', 'UTC')[0]
		const result = moveOccurrence(event, canonical.properties, 'Gym', occurrence, { start: '2026-12-22', startMinutes: 17 * 60, end: '2026-12-22', endMinutes: 18 * 60 }, 'following')
		const applied = await applyEdit(vault.app, file as never, result, names)
		expect(applied.created?.path).toBe('Calendar/Gym 2026-12-22.md')
		expect(vault.files.get('Calendar/Gym 2026-12-22.md')!.frontmatter).toEqual(theirs)
	})
})

describe('putting whole notes back (a saved handwriting page)', () => {
	test('undo removes a note the save made, rewrites one it changed, and redo puts the save back', async () => {
		const vault = fakeApp()
		vault.addFolder('Calendar')
		vault.addFolder('Calendar/Ink')
		const changed = vault.add('Calendar/Ink/2026-12-16.md', {}, 'old writing')
		const before = [await noteStateAt(vault.app, 'Calendar/Ink/2026-12-16.md'), await noteStateAt(vault.app, 'Calendar/Ink/2026-12-17.md')]
		expect(before.map((b) => b.text)).toEqual(['old writing', null])
		// The save:
		vault.files.get(changed.path)!.text = 'new writing'
		vault.add('Calendar/Ink/2026-12-17.md', {}, 'a new day')

		const redo = await restoreNotes(vault.app, before)()
		expect(vault.files.get('Calendar/Ink/2026-12-16.md')!.text).toBe('old writing')
		expect(vault.files.has('Calendar/Ink/2026-12-17.md')).toBe(false)
		expect(vault.trash).toEqual(['Calendar/Ink/2026-12-17.md'])

		const undoAgain = await redo!()
		expect(vault.files.get('Calendar/Ink/2026-12-16.md')!.text).toBe('new writing')
		expect(vault.files.get('Calendar/Ink/2026-12-17.md')!.text).toBe('a new day')
		await undoAgain!()
		expect(vault.files.get('Calendar/Ink/2026-12-16.md')!.text).toBe('old writing')
	})

	test('a day the save emptied (its note trashed) comes back on undo, folder and all', async () => {
		const vault = fakeApp()
		const before = [{ path: 'Calendar/Ink/2026-12-18.md', text: 'erased writing' }]
		await restoreNotes(vault.app, before)()
		expect(vault.files.get('Calendar/Ink/2026-12-18.md')!.text).toBe('erased writing')
	})
})
