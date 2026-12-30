import { expect, test } from 'bun:test'
import type { HeldFile } from '@oxidian/sync-client'
import type { MarkedFolder, UnreadNote, UpdateLeft } from '@oxidian/protocol'
import { TellHeld, type ToldMade } from './tell-held'

const file = (path: string, reason: HeldFile['reason'] = 'was-closed'): HeldFile => ({ fileId: path, path, reason, device: null, embedded: true })

/** A device, what the server lists, and what is said. `quiet` lets the wait pass. */
function device() {
	const list = { files: [] as HeldFile[], folders: [] as MarkedFolder[], unread: [] as UnreadNote[], left: undefined as UpdateLeft | null | undefined }
	const said: string[] = []
	let told: readonly string[] = []
	let toldMade: ToldMade = {}
	let now = 0
	let due: (() => void) | null = null
	let isOffline = false
	const make = () =>
		new TellHeld({
			held: async () => {
				if (isOffline) throw new Error('No connection.')
				return { files: [...list.files], folders: [...list.folders], unread: [...list.unread], left: list.left }
			},
			pathOf: (fileId) => (fileId.startsWith('gone') ? null : `In/${fileId}`),
			told: () => told,
			setTold: (keys) => void (told = keys),
			toldMade: () => toldMade,
			setToldMade: (all) => void (toldMade = all),
			now: () => now,
			notice: (text) => void said.push(text),
			after: (_ms, run) => {
				due = run
				return () => void (due = null)
			}
		})
	const quiet = async () => {
		due?.()
		due = null
		await Bun.sleep(0)
	}
	/** The list is this now, and Oxidian (started anew) hears that something came into it. */
	const tell = async (...files: HeldFile[]) => {
		list.files = files
		make().soon()
		await quiet()
	}
	return { list, said, make, quiet, tell, offline: (is: boolean) => void (isOffline = is), wait: (ms: number) => void (now += ms) }
}

/** A new file that waits as an AI access made it. */
const made = (path: string, name: string | null = 'Claude'): HeldFile => ({ ...file(path, 'agent-made'), ...(name === null ? {} : { agent: { agentId: name, name } }) })
const HOUR = 3_600_000
const SEE = 'See Settings → Oxidian → Sync → Held back from others.'

test('from when something is new until it is said, it is due; no more once sync stops, or when the list can’t be read', async () => {
	const d = device()
	d.list.files = [file('a.md')]
	const held = d.make()
	expect(held.isDue).toBe(false)
	held.soon()
	expect(held.isDue).toBe(true)
	const read = d.quiet()
	// (The list is being asked for.)
	expect([held.isDue, d.said]).toEqual([true, []])
	await read
	expect([held.isDue, d.said.length]).toEqual([false, 1])
	held.soon()
	held.end()
	expect(held.isDue).toBe(false)
	d.offline(true)
	held.soon()
	await d.quiet()
	expect(held.isDue).toBe(false)
})

test('the first files an AI access made that wait are told of once, with the access and how many; more of them only after a day', async () => {
	const d = device()
	await d.tell(made('a.md'), made('b.md'), made('c.md'))
	const said = `Sync: 3 files that “Claude” made wait for you. Others don’t see them until you share them. ${SEE}`
	expect(d.said).toEqual([said])
	// More of them, some shared meanwhile: it isn't said again.
	await d.tell(made('b.md'), made('c.md'), made('d.md'))
	await d.tell(made('d.md'), made('e.md'))
	expect(d.said).toHaveLength(1)
	d.wait(25 * HOUR)
	await d.tell(made('d.md'), made('e.md'), made('f.md'))
	expect(d.said).toEqual([said, said])
	// Nothing new came since: nobody is told of the same again, however long it waits.
	d.wait(100 * HOUR)
	await d.tell(made('d.md'), made('f.md'))
	expect(d.said).toHaveLength(2)
})

test('once all of an access’s files were shared, the next one is told of at once; what came within a day is said after it', async () => {
	const d = device()
	await d.tell(made('a.md'))
	await d.tell(made('b.md'))
	const said = `Sync: 1 file that “Claude” made waits for you. Others don’t see it until you share it. ${SEE}`
	expect(d.said).toEqual([said, said])
	await d.tell(made('b.md'), made('c.md'))
	expect(d.said).toHaveLength(2)
	d.wait(25 * HOUR)
	await d.tell(made('b.md'), made('c.md'))
	expect(d.said).toHaveLength(3)
})

test('each access is told of by itself, all that are new in one line, and beside files that were moved', async () => {
	const d = device()
	const first = [made('a.md'), made('b.md'), made('c.csv', 'Codex'), made('d.csv', null)]
	await d.tell(...first)
	expect(d.said).toEqual([`Sync: 2 files that “Claude” made, 1 that “Codex” made and 1 that an AI made wait for you. Others don’t see them until you share them. ${SEE}`])
	await d.tell(...first, made('e.md'), made('f.md', 'Third'), file('moved.md'))
	expect(d.said.slice(1)).toEqual([`Sync: others don’t see moved.md yet: it waits for you. ${SEE}`, `Sync: 1 file that “Third” made waits for you. Others don’t see it until you share it. ${SEE}`])
})

test('one line for all that came, once it’s quiet, and by what is in the list then', async () => {
	const d = device()
	const tell = d.make()
	d.list.files = [file('Journal/1.md'), file('Journal/2.md')]
	tell.soon()
	// Its folder was marked meanwhile: the files go by that, and aren't in the list any more.
	d.list.files = []
	d.list.folders = [{ folder: 'Journal', was: 'Diary' }]
	tell.soon()
	await d.quiet()
	expect(d.said).toEqual(['Sync: “Journal” is Private, as “Diary” was before. See Settings → Oxidian → Sync → Held back from others.'])
})

test('it says which file of theirs each looks like a copy of, once, and of none that isn’t here', async () => {
	const d = device()
	d.list.files = [{ ...file('Mirror/a.md'), like: 'a.md' }, { ...file('Mirror/a.csv'), like: 'a.md' }, { ...file('b.md'), like: 'gone.md' }]
	d.make().soon()
	await d.quiet()
	expect(d.said).toEqual(['Sync: others don’t see Mirror/a.md, Mirror/a.csv, b.md yet: they wait for you. They look like copies of In/a.md. See Settings → Oxidian → Sync → Held back from others.'])
})

test('nothing in the list: nothing is said; nor of what was said before, on the next start either', async () => {
	const d = device()
	d.make().soon()
	await d.quiet()
	expect(d.said).toEqual([])
	d.list.files = [file('a.md'), file('new.md', 'waiting')]
	d.make().soon()
	await d.quiet()
	d.make().soon()
	await d.quiet()
	expect(d.said).toHaveLength(1)
	d.list.files.push(file('b.md'))
	d.make().soon()
	await d.quiet()
	expect(d.said[1]).toContain('b.md')
	expect(d.said[1]).not.toContain('a.md')
})

test('the list can’t be asked for: it’s said the next time', async () => {
	const d = device()
	const tell = d.make()
	d.list.files = [file('a.md')]
	d.offline(true)
	tell.soon()
	await d.quiet()
	expect(d.said).toEqual([])
	d.offline(false)
	tell.soon()
	await d.quiet()
	expect(d.said).toHaveLength(1)
})

test('a file that made place for another is named, with where it is', async () => {
	const d = device()
	const tell = d.make()
	d.list.files = [file('Open/a.md')]
	tell.soon()
	tell.gone('Open/a.md')
	await d.quiet()
	expect(d.said).toEqual(['Sync: others don’t see Open/a.md yet: it waits for you. The file that was there before, Open/a.md, is under Recently deleted. See Settings → Oxidian → Sync → Held back from others.'])
})

test('files that wait as no note shows them are told of once each; whatever else is held is not', async () => {
	const d = device()
	const unshown = (path: string): HeldFile => ({ ...file(path, 'held'), embedded: false, unshown: true })
	await d.tell(unshown('a.png'), file('b.md', 'held'), file('c.png', 'waiting'))
	await d.tell(unshown('a.png'), unshown('d.png'))
	await d.tell(unshown('a.png'), unshown('d.png'))
	expect(d.said).toEqual(['a.png', 'd.png'].map((path) => `Sync: others don’t see ${path} yet: it waits for you. ${SEE}`))
})

test('200 new files that no note is known of: one notice, none at the next start, and none for one that waits for its device', async () => {
	const d = device()
	const unclear = (path: string): HeldFile => ({ ...file(path, 'waiting'), device: 'Phone', unclear: true })
	const files = Array.from({ length: 200 }, (_, i) => unclear(`${i}.png`))
	const device1 = d.make()
	for (let i = 0; i < 200; i++) {
		d.list.files = [...files.slice(0, i + 1), file('c.png', 'waiting')]
		device1.soon()
	}
	await d.quiet()
	expect(d.said).toEqual([`Sync: others don’t see 200 files yet: they wait for you. ${SEE}`])
	// Obsidian is opened again, and again.
	await d.tell(...files)
	await d.tell(...files)
	expect(d.said).toHaveLength(1)
	await d.tell(...files, unclear('one.png'))
	expect(d.said.slice(1)).toEqual([`Sync: others don’t see one.png yet: it waits for you. ${SEE}`])
})

test('notes that others don’t get as their properties can’t be read are told of once each, by name, and again when it comes to that again', async () => {
	const d = device()
	const hear = async (...paths: string[]) => {
		d.list.unread = paths.map((path) => ({ fileId: path, path, why: 'says-private' }))
		await d.tell()
	}
	const right = (one = true) => `Open ${one ? 'the note' : 'each note'} and look at its first lines, between the two ---: often one of them is there twice, or the second --- is missing.`
	await hear('Trip.md')
	const said = `Sync: the properties of Trip.md can’t be read, and a line in them says Private. So others don’t see it. ${right()} ${SEE}`
	expect(d.said).toEqual([said])
	await hear('Trip.md')
	expect(d.said).toHaveLength(1)
	await hear('Trip.md', 'Plan.md', 'Menu.md')
	expect(d.said[1]).toBe(`Sync: the properties of Plan.md and Menu.md can’t be read, and a line in each says Private. So others don’t see them. ${right(false)} ${SEE}`)
	await hear('a.md', 'b.md', 'c.md', 'd.md')
	expect(d.said[2]).toStartWith('Sync: the properties of 4 notes can’t be read')
	// It was put right since the list was last read, and isn't any more.
	await hear('Trip.md')
	expect(d.said[3]).toBe(said)
	// Its line went, and it can't be read still: that's another thing to say, once.
	const stays = async (...paths: string[]) => {
		d.list.unread = paths.map((path) => ({ fileId: path, path, why: 'as-it-was' }))
		await d.tell()
	}
	await stays('Trip.md')
	expect(d.said[4]).toBe(`Sync: the properties of Trip.md can’t be read. So others don’t get it yet, or only those who had it before. ${right()} ${SEE}`)
	await stays('Trip.md')
	expect(d.said).toHaveLength(5)
	await stays('Trip.md', 'a.md', 'b.md')
	expect(d.said[5]).toBe(`Sync: the properties of a.md and b.md can’t be read. So others don’t get them yet, or only those who had them before. ${right(false)} ${SEE}`)
	// What else can be wrong with one is said in other words.
	d.list.unread = [{ fileId: 'x', path: 'x.md', why: 'off-top' }, { fileId: 'y', path: 'y.md', why: 'long-link' }]
	await d.tell()
	expect(d.said.slice(6)).toEqual([
		`Sync: x.md says Private, but the properties aren’t at the top of the note. So others don’t see it. Open the note and look at its first lines: nothing may stand above the properties, and the line above them is three dashes, ---, and nothing else. ${SEE}`,
		`Sync: a link in y.md is too long to read. So others don’t get it yet, or only those who had it before. Look in the note for a link or a tag that goes on for thousands of letters, and shorten it. ${SEE}`
	])
})

test('files that others don’t get any more since an update are told of once, by their number, and again after another', async () => {
	const d = device()
	const hear = async (left?: UpdateLeft | null) => {
		d.list.left = left
		await d.tell()
	}
	// (A server from before says nothing of it, and one with nothing to say, null.)
	await hear()
	await hear(null)
	expect(d.said).toEqual([])
	await hear({ files: 1234, at: 7 })
	await hear({ files: 1234, at: 7 })
	const all = 'Sync: since the update, drawings, tables and pictures in the properties count too for who gets a file.'
	const see = 'The Sharing view says who gets a file.'
	expect(d.said).toEqual([`${all} Others don’t get 1,234 files of yours any more, as only notes that they don’t get show them. ${see}`])
	await hear({ files: 1, stay: 2, at: 9 })
	expect(d.said[1]).toBe(`${all} Others don’t get a file of yours any more, as only notes that they don’t get show it. Somebody who changed 2 files of yours, or shows them in a note of their own, still has them. ${see}`)
	await hear({ files: 0, stay: 1, at: 10 })
	expect(d.said[2]).toBe(`${all} Somebody who changed a file of yours, or shows it in a note of their own, still has it. ${see}`)
	expect(d.said).toHaveLength(3)
})
