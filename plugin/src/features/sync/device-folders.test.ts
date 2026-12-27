import { describe, expect, test } from 'bun:test'
import type { DeviceModeSetting } from '@oxidian/sync-client'
import { awaitedText, choiceFiles, choiceMeaning, choicesFor, chosenText, countIn, insideText, placeText, saysNothing, sizesOf, spelledAs, typedPlace, type Known, type Sizes } from './device-folders'

const read = (text: string) => typedPlace(text, '.obsidian')
const problem = (text: string) => {
	const at = read(text)
	return at && 'problem' in at ? at.problem : null
}
const file = (path: string, size = 1024, more: { kind?: 'note' | 'blob'; deleted?: boolean } = {}) => ({ path, size, kind: 'blob' as const, deleted: false, ...more })
const known = (sizes: Sizes | null, more: Partial<Known> = {}): Known => ({ sizes, here: 0, waiting: 0, isCounted: true, connected: true, ...more })
const note = (path: string) => file(path, 0, { kind: 'note' })

describe("a folder's place as typed", () => {
	test('is that one place in the vault, however its slashes are written', () => {
		for (const text of ['Projects/Site/.cache', ' Projects/Site/.cache/ ', '/Projects/Site/.cache', 'Projects\\Site\\.cache\\', './Projects//Site/.cache']) expect(read(text)).toEqual({ place: 'Projects/Site/.cache' })
		expect(read('.cache')).toEqual({ place: '.cache' })
		// (An accent typed apart from its letter is the same name.)
		expect(read('Cafe\u0301')).toEqual({ place: 'Caf\u00e9' })
		// (What a phone's keyboard adds after a word, and a kind of space that looks like one.)
		expect(read('Projects /My\u00a0Site /.cache')).toEqual({ place: 'Projects/My Site/.cache' })
		expect([read(''), read('  ')]).toEqual([null, null])
	})

	test('a * is no place, and is told so', () => {
		for (const text of ['*', '.cache/*', 'tmp-*', '**/.cache']) expect(problem(text)).toStartWith("A * can't stand for part of a name here.")
	})

	test('neither is the whole vault, or a place outside it', () => {
		for (const text of ['/', '\\', '.', './']) expect(problem(text)).toStartWith('This is the whole vault.')
		for (const text of ['..', '../Other', 'Notes/../../Other', 'Notes\\..']) expect(problem(text)).toStartWith("A place can't have .. in it.")
		for (const text of ['C:\\Vault\\Notes', 'c:/Vault', 'D:', '\\\\server\\share', '~/Vault', 'file:///home/Vault']) expect(problem(text)).toStartWith('This is a place on your computer.')
	})

	test('the settings folder stays, whatever it is called, in any letter case, and all that is in it', () => {
		for (const text of ['.obsidian', '.Obsidian/', '/.obsidian', '.OBSIDIAN\\plugins', '.obsidian/plugins/x']) expect(problem(text)).toStartWith(".obsidian holds Obsidian's settings")
		expect(typedPlace('.settings/themes', '.settings')).toEqual({ problem: ".settings holds Obsidian's settings and plugins, so every device keeps it." })
		// (A folder around it, too.)
		expect(typedPlace('Config', 'config/notes')).toHaveProperty('problem')
		// (Another name of the same folder, as Windows may open it.)
		expect(problem('OBSIDI~1/plugins')).toContain('never syncs')
		expect(read('Notes/.obsidian')).toEqual({ place: 'Notes/.obsidian' })
		expect(read('.obsidian-notes')).toEqual({ place: '.obsidian-notes' })
	})

	test('what never syncs is no choice', () => {
		for (const text of ['.oxidian', '.Oxidian/unsaved', 'Projects/Site/.git', 'Projects/Site/node_modules/x']) expect(problem(text)).toContain('never syncs')
	})
})

describe('how much is in a folder', () => {
	const sizes = sizesOf([note('Projects/Plan.md'), note('Projects/Site/.cache/Log.md'), file('projects/site/.cache/a.bin', 2048), file('Projects/Site/.cache/b.bin'), file('Projects/Site/.cache/gone.bin', 9999, { deleted: true }), file('Top.png', 10)])
	const inside = (place: string) => sizes.get(place.toLowerCase())

	test('every folder above a file has it, in any letter case, and a deleted one is nowhere', () => {
		expect(inside('Projects')).toEqual({ path: 'Projects', notes: 2, files: 2, bytes: 3072, hidden: true, isFile: false })
		expect(inside('Projects/Site/.cache')).toEqual({ path: 'Projects/Site/.cache', notes: 1, files: 2, bytes: 3072, hidden: false, isFile: false })
		expect(inside('Top.png')).toMatchObject({ files: 1, bytes: 10, isFile: true })
		expect(inside('Project')).toBeUndefined()
	})

	test('in words', () => {
		expect(insideText(inside('Projects')!)).toBe('2 notes and 2 other files (3.0 KB)')
		expect(insideText(inside('Projects/Plan.md')!)).toBe('1 note')
		expect(insideText(inside('Top.png')!)).toBe('1 file (10 B)')
	})

	test('files in some places are counted for each of them, and for no folder that only begins alike', () => {
		const counts = countIn(['Archive', 'archive/Old', 'Arch'], ['Archive/a', 'Archive/Old/b', 'archive/old/c', 'Archive2/d'])
		expect([...counts]).toEqual([['Archive', 3], ['archive/Old', 2], ['Arch', 0]])
	})

	test('20,000 files are counted in one go, and then fifty places cost nothing', () => {
		const list = Array.from({ length: 20_000 }, (_, i) => file(`Area ${i % 40}/Project ${i % 400}/.cache/part ${i % 7}/${i}.bin`))
		const places = Array.from({ length: 50 }, (_, i) => `Area ${i % 40}/Project ${i}`)
		let started = performance.now()
		const many = sizesOf(list)
		// (Far more than it takes, and far less than one count for each place would.)
		expect(performance.now() - started).toBeLessThan(1500)
		started = performance.now()
		for (let i = 0; i < 100; i++) for (const place of places) placeText(place, [], known(many))
		expect(performance.now() - started).toBeLessThan(500)
		expect(many.get('area 1')!.files).toBe(500)
	})
})

test('a place is spelled as the vault has it, as far down as that is known', () => {
	const apart = 'Caf\u00e9'.normalize('NFD')
	const sizes = sizesOf([file(`${apart}/Site/a.bin`)])
	expect(spelledAs('CAF\u00c9/site/New', [], sizes)).toBe(`${apart}/Site/New`)
	expect(spelledAs('Caf\u00e9/Site', [{ path: apart, mode: 'skip' }], null)).toBe(`${apart}/Site`)
	expect(spelledAs('Caf\u00e9/Site', [], null)).toBe('Caf\u00e9/Site')
})

test('without sync it is said why there is no list', () => {
	expect(awaitedText({ kind: 'starting' }, true)).toBe('Sync is still loading on this device. The list comes once it has.')
	expect(awaitedText({ kind: 'starting' }, false)).toBe("Sync isn't running on this device now. The list comes once sync runs.")
	expect(awaitedText({ kind: 'not-started', problem: 'the database is broken' }, false)).toMatch(/^Off: sync couldn't start on this device \(the database is broken\).* The list comes once sync runs\.$/)
	expect(awaitedText({ kind: 'not-joined', note: null }, false)).toStartWith("Off: this device hasn't joined a vault")
})

describe('what can be chosen, and what each choice does', () => {
	const away: DeviceModeSetting = { path: 'Projects', mode: 'skip' }
	const said = (choice: DeviceModeSetting, others: DeviceModeSetting[] = []) => choiceMeaning(choice, [...others, choice])
	const files = (choice: DeviceModeSetting, sizes: Sizes | null, { waiting = 0, left = 0, isCounted = true } = {}) => choiceFiles(choice, sizes, { waiting, left, isCounted })

	test('all but what holds, and a hidden folder never on demand', () => {
		expect(choicesFor('Archive', [])).toEqual(['skip', 'demand'])
		expect(choicesFor('Archive', [{ path: 'archive', mode: 'demand' }])).toEqual(['skip', 'keep'])
		expect(choicesFor('Site/.cache', [])).toEqual(['skip'])
		expect(choicesFor('Site/.cache/deep', [])).toEqual(['skip'])
		expect(choicesFor('Projects/.cache', [away])).toEqual(['keep'])
		// (Chosen before, or elsewhere: it's listed, and can be left.)
		expect(choicesFor('Site/.cache', [{ path: 'Site/.cache', mode: 'demand' }])).toEqual(['skip', 'keep'])
	})

	test('a folder that is not there (yet) is said to be empty, and only when that is known', () => {
		expect(placeText('Nowhere', [], known(new Map()))).toStartWith('No synced file is in Nowhere so far.')
		expect(placeText('Nowhere', [], known(null))).toStartWith('On demand')
		// (Here since the vault was last counted.)
		expect(placeText('New', [], known(new Map(), { here: 1 }))).toStartWith('In New: 1 file on this device.')
		expect(placeText('Nowhere', [], known(null, { connected: false }))).toStartWith("This device has no synced file in Nowhere. Whether your other devices have it can't be told")
	})

	test('until all files here are counted, no number is given as all of them, and none is not said', () => {
		const uncounted = { isCounted: false }
		expect(placeText('New', [], known(new Map(), { ...uncounted, here: 3 }))).toStartWith('In New: at least 3 files on this device.')
		expect(placeText('New', [], known(new Map(), uncounted))).toStartWith("Sync knows of no file in New so far, but it hasn't gone through all files on this device yet. On demand")
		expect(placeText('New', [], known(null, { ...uncounted, connected: false }))).toStartWith("Sync knows of no file in New so far, but it hasn't gone through all files on this device yet. Check the name.")
		expect(chosenText('New', 'skip', known(new Map(), uncounted))).toBe('New: not kept on this device.')
		expect(files({ path: 'Archive', mode: 'skip' }, null, { left: 1, isCounted: false })).toBe('At least 1 file is still here: open now, not sent yet, or made here since.')
		expect(files(away, new Map(), { isCounted: false })).toBe('')
	})

	test('before a choice, what other programs meet there', () => {
		const sizes = sizesOf([file('Projects/Site/.cache/a.bin'), file('Archive/b.bin')])
		expect(placeText('Projects/Site/.cache', [], known(sizes))).toStartWith("In Projects/Site/.cache: 1 file (1.0 KB). Obsidian doesn't show this folder")
		expect(placeText('Projects', [], known(sizes))).toEndWith('That goes for the hidden folders in it too.')
		expect(placeText('Archive', [], known(sizes))).toEndWith('can be lost.')
		expect(placeText('Archive/b.bin', [], known(sizes))).toStartWith('Archive/b.bin is 1 file (1.0 KB).')
		expect(placeText('Projects/Site', [away], known(sizes))).toContain("It isn't on this device now, as you chose for Projects. Keep here brings its files to this device.")
	})

	test('files on demand that are not downloaded are not said to be here', () => {
		const offline = { connected: false }
		expect(placeText('Photos', [], known(null, { ...offline, waiting: 1 }))).toStartWith("In Photos: 1 file that isn't downloaded.")
		expect(placeText('Photos', [], known(null, { ...offline, here: 3, waiting: 2, isCounted: false }))).toStartWith("In Photos: at least 3 files on this device and 2 files that aren't downloaded.")
		expect(chosenText('Photos', 'skip', known(null, { ...offline, waiting: 1 }))).toBe('Photos: not kept on this device.')
	})

	test('a hidden folder in one on demand is not told that this cannot be, but what it means', () => {
		const text = placeText('Photos/.cache', [{ path: 'Photos', mode: 'demand' }], known(null))
		expect(text).toStartWith("It is on demand now, as you chose for Photos: programs find its files empty until they're downloaded, and what they write into them can be lost. Keep here brings its files to this device. Obsidian doesn't show this folder")
		expect(text).not.toContain("can't be chosen")
		expect(placeText('Photos/.cache', [], known(null))).toEndWith("On demand can't be chosen here: programs would find the files empty, and what they write into them could be lost.")
	})

	test('a hidden folder in one that is not kept is only offered back, so nothing is said of files that leave', () => {
		const text = placeText('Projects/.cache', [away], known(new Map()))
		expect(text).toEndWith('as you chose for Projects. Keep here brings its files to this device.')
	})

	test('once chosen, no more is said than is so', () => {
		const sizes = sizesOf([file('Archive/b.bin')])
		expect(chosenText('Archive', 'skip', known(sizes))).toBe('Archive: not kept on this device.')
		expect(chosenText('Archvie', 'skip', known(sizes))).toBe('Archvie: not kept on this device. It had no synced file here.')
		expect(chosenText('Archive', 'keep', known(sizes))).toBe('Archive: kept on this device.')
		expect(chosenText('Archive', 'keep', known(sizes, { connected: false }))).toEndWith("What isn't here yet comes once sync is connected.")
	})

	test('each choice in the list, in words', () => {
		expect(said({ path: 'Archive', mode: 'skip' })).toBe('Not kept on this device.')
		expect(said({ path: 'Archive', mode: 'demand' })).toBe('On demand: files download when you open them.')
		expect(said({ path: '.cache', mode: 'demand' })).toStartWith("On demand. Obsidian doesn't show this folder, so its files only come with Download now.")
		expect(said({ path: 'Projects/Site', mode: 'keep' }, [away])).toBe("Kept on this device, though Projects isn't.")
	})

	test('how much each choice is about', () => {
		const sizes = sizesOf([note('Projects/a.md'), note('a.md')])
		expect([files(away, null), files(away, sizes), files({ path: 'a.md', mode: 'skip' }, sizes), files(away, new Map())]).toEqual(['', 'In it: 1 note.', "It's 1 note.", 'No synced file is in it so far.'])
		expect(files(away, sizes, { left: 2 })).toBe('In it: 1 note. 2 files are still here: open now, not sent yet, or made here since.')
		expect(files({ path: 'Projects', mode: 'demand' }, null, { waiting: 1 })).toBe("1 file isn't downloaded.")
		expect(files({ path: 'Projects', mode: 'keep' }, sizes, { waiting: 1, left: 1 })).toBe('In it: 1 note.')
	})

	test('one that changes nothing now says so', () => {
		const kept: DeviceModeSetting = { path: 'Projects/Site', mode: 'keep' }
		expect(saysNothing(kept, [away, kept])).toBe(false)
		expect(saysNothing(kept, [kept])).toBe(true)
		expect(said(kept)).toBe('Kept on this device, as it would be anyway. This choice changes nothing now.')
		expect(said({ path: 'Projects/Old', mode: 'skip' }, [away])).toBe('Not kept on this device, as Projects is. This choice changes nothing now.')
	})
})
