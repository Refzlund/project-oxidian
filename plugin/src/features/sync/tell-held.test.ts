import { expect, test } from 'bun:test'
import type { HeldFile } from '@oxidian/sync-client'
import type { MarkedFolder } from '@oxidian/protocol'
import { TellHeld } from './tell-held'

const file = (path: string, reason: HeldFile['reason'] = 'was-closed'): HeldFile => ({ fileId: path, path, reason, device: null, embedded: true })

/** A device, what the server lists, and what is said. `quiet` lets the wait pass. */
function device() {
	const list = { files: [] as HeldFile[], folders: [] as MarkedFolder[] }
	const said: string[] = []
	let told: readonly string[] = []
	let due: (() => void) | null = null
	let isOffline = false
	const make = () =>
		new TellHeld({
			held: async () => {
				if (isOffline) throw new Error('No connection.')
				return { files: [...list.files], folders: [...list.folders] }
			},
			pathOf: (fileId) => (fileId.startsWith('gone') ? null : `In/${fileId}`),
			told: () => told,
			setTold: (keys) => void (told = keys),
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
	return { list, said, make, quiet, offline: (is: boolean) => void (isOffline = is) }
}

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
	expect(d.said).toEqual(['Sync: others don’t see Mirror/a.md, Mirror/a.csv, b.md until you share them. They look like copies of In/a.md. See Settings → Oxidian → Sync → Held back from others.'])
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
	expect(d.said).toEqual(['Sync: others don’t see Open/a.md until you share it. The file that was there before, Open/a.md, is under Recently deleted. See Settings → Oxidian → Sync → Held back from others.'])
})
