import { afterEach, beforeEach, expect, test } from 'bun:test'
import { offline, online, randomBytes, until, World, type TestDevice } from '../../../../server/tests/harness'
import { SyncError } from '@oxidian/protocol'
import { NotTaken } from './notice-text'

/** What a person reads when the real server turns a change of theirs down, with everything that the engine tells of it (`notice-text.test.ts` has the words). */
let world: World
let anna: TestDevice
let basia: TestDevice
/** What is said to Basia, in order: what has been told of it is gathered until `gathered` is called. */
let said: string[] = []
let gathered = () => {}
let notTaken: NotTaken

const rule = (folder: string, level: 'read' | 'hidden' | 'edit') => ({ id: folder, filter: `file.inFolder("${folder}")`, who: 'everyone' as const, level })

beforeEach(async () => {
	said = []
	gathered = () => {}
	world = new World()
	anna = await world.setup('Anna')
	await online(anna)
	basia = await world.join(await anna.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	for (const path of ['Site/a.md', 'Site/b.md', 'Site/c.md', 'Open/n.md']) anna.fs.put(path, 'one\n')
	anna.fs.put('Site/map.png', randomBytes(500, 1))
	anna.fs.put('.obsidian/snippets/wide.css', 'a {}')
	await anna.engine.api.setRules([rule('Site', 'read')])
	const { engine } = basia
	notTaken = new NotTaken({
		configDir: '.obsidian',
		mayOnlyRead: (path) => engine.mayOnlyRead(path),
		notice: (text) => (said.push(text), { hide() {} }),
		now: () => Date.now(),
		after: (_ms, run) => {
			gathered = run
			return () => (gathered = () => {})
		}
	})
	engine.on('unsaved', (kept) => notTaken.unsaved(kept))
	engine.on('refused', (refused) => notTaken.refused(refused))
	engine.on('file-removed', ({ path, reason }) => reason === 'hidden' && !notTaken.closed(path) && said.push(`${path} is no longer shared with you.`))
	await online(basia)
	await world.settle()
	expect(said).toEqual([])
})
afterEach(() => world.stop())

/** All that is said to her by the end, over several looks at the whole vault. */
async function told(): Promise<string[]> {
	for (let look = 0; look < 3; look++) {
		await world.settle(2)
		gathered()
		gathered = () => {}
	}
	return said.splice(0)
}
const remove = async (...paths: string[]) => {
	for (const path of paths) {
		notTaken.changed(path)
		await basia.fs.remove(path, false)
	}
}

test('she writes in a note and in a picture that she may only read', async () => {
	basia.fs.put('Site/a.md', 'hers\n')
	expect(await told()).toEqual([
		'Sync: you may only read Site/a.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Site/a.md.'
	])
	basia.fs.put('Site/map.png', randomBytes(600, 2))
	expect(await told()).toEqual([
		'Sync: you may only read Site/map.png, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Site/map.png.'
	])
	expect(basia.fs.text('.oxidian/unsaved/Site/a.md')).toBe('hers\n')
	expect(basia.fs.files.has('.oxidian/unsaved/Site/map.png')).toBe(true)
})

test('the same edit once more is undone once more, and told of once more', async () => {
	const texts: Record<string, string | Uint8Array> = { 'Site/a.md': 'hers\n', 'Site/map.png': randomBytes(600, 2) }
	for (const [path, content] of Object.entries(texts))
		for (let time = 0; time < 3; time++) {
			basia.fs.put(path, content)
			expect(await told()).toEqual([`Sync: you may only read ${path}, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/${path}.`])
		}
	expect(basia.fs.text('Site/a.md')).toBe('one\n')
})

test('a picture that she may only read by now, on a line that brings the shared one late or not at all: the reason is there at once', async () => {
	anna.fs.put('Open/map.png', randomBytes(500, 3))
	await world.settle()
	await anna.engine.api.setRules([rule('Site', 'read'), rule('Open', 'read')])
	const heard: string[] = []
	basia.engine.on('unsaved', () => void heard.push('unsaved'))
	basia.engine.on('refused', ({ code, copy }) => void heard.push(`${code} ${copy}`))
	basia.engine.api.getChunk = async () => {
		heard.push('asked for the shared one')
		throw new SyncError('network')
	}
	basia.fs.put('Open/map.png', randomBytes(600, 4))
	basia.engine.fileChanged('Open/map.png')
	await until(() => heard.includes('asked for the shared one'))
	expect(heard.slice(0, 3)).toEqual(['unsaved', 'forbidden .oxidian/unsaved/Open/map.png', 'asked for the shared one'])
	expect(await told()).toEqual([
		'Sync: you may only read Open/map.png, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Open/map.png.'
	])
})

test('what she writes right before sync stops, in a note that she may only read by now', async () => {
	await anna.engine.api.setRules([rule('Site', 'read'), rule('Open', 'read')])
	basia.fs.put('Open/n.md', 'hers\n')
	basia.engine.fileChanged('Open/n.md')
	notTaken.end()
	await basia.engine.stop()
	notTaken.end()
	expect(said).toEqual([
		'Sync: you may only read Open/n.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Open/n.md.'
	])
})

test('a note that got another name while sync was off is closed to her meanwhile: that is what she reads of the new name too', async () => {
	await offline(basia)
	await basia.fs.rename('Open/n.md', 'Open/m.md')
	await anna.engine.api.setRules([rule('Site', 'read'), rule('Open', 'hidden')])
	await online(basia)
	expect(await told()).toEqual([
		'Open/n.md is no longer shared with you.',
		'Sync: you no longer have access to Open/m.md. You had made changes there that weren’t sent yet. Your version is kept in .oxidian/unsaved/Open/m.md.'
	])
})

test('she types twice in such a note as it is open: one notice', async () => {
	const note = (await basia.engine.openNote('Site/a.md'))!
	await until(() => note.answered === true)
	note.text.insert(0, 'hers ')
	await Bun.sleep(200)
	note.text.insert(0, 'more ')
	await Bun.sleep(200)
	expect(await told()).toEqual([
		'Sync: you may only read Site/a.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your versions are kept in the folder .oxidian/unsaved.'
	])
	note.release()
})

test('she deletes notes that she may only read: told once, however often it is tried; and once more as she does it again', async () => {
	await remove('Site/a.md')
	expect(await told()).toEqual(['Sync: you may only read Site/a.md, so it stays as it is for everyone else. If you need to change it, ask its owner.'])
	expect(basia.events.filter((e) => e.type === 'refused').length).toBeGreaterThan(3)
	expect(anna.fs.text('Site/a.md')).toBe('one\n')

	await remove('Site/b.md', 'Site/c.md')
	expect(await told()).toEqual(['Sync: you may only read Site/b.md, Site/c.md, so they stay as they are for everyone else. If you need to change them, ask their owner.'])

	anna.fs.put('Site/a.md', 'one\ntwo\n')
	await world.settle()
	expect(basia.fs.text('Site/a.md')).toBe('one\ntwo\n')
	await remove('Site/a.md')
	expect(await told()).toHaveLength(1)
})

test('she moves a note that she may only read: told once, however often it is tried', async () => {
	for (const path of ['Site/a.md', 'Open/a.md']) notTaken.changed(path)
	await basia.fs.rename('Site/a.md', 'Open/a.md')
	const now = await told()
	expect(now).toHaveLength(1)
	expect(now[0]).toStartWith('Sync: you may only read ')
	expect(basia.events.filter((e) => e.type === 'refused').length).toBeGreaterThan(1)
	expect(anna.fs.text('Site/a.md')).toBe('one\n')
})

test('she changes a snippet that everybody shares, and adds one', async () => {
	basia.fs.put('.obsidian/snippets/wide.css', 'b {}')
	expect(await told()).toEqual([
		'Sync: only an admin can change .obsidian/snippets/wide.css, so nobody else gets what you changed. Your version is kept in .oxidian/unsaved/.obsidian/snippets/wide.css.'
	])
	basia.fs.put('.obsidian/snippets/mine.css', 'c {}')
	expect(await told()).toEqual(['Sync: only an admin can change .obsidian/snippets/mine.css, so nobody else gets what you changed.'])
})

test('she pastes more into a note of her own than the server keeps: nothing is said of admins, nor of access', async () => {
	basia.fs.put('Open/n.md', 'x'.repeat(5_000_000))
	expect(await told()).toEqual([
		'Sync: with what you added, Open/n.md would be too large to sync, so it stays as it is for everyone else. To add it all, spread it over several notes. Your version is kept in .oxidian/unsaved/Open/n.md.'
	])
})

test('files she wrote in offline are closed to her meanwhile: one notice for them, and one for each that just goes', async () => {
	await offline(basia)
	basia.fs.put('Open/n.md', 'hers\n')
	basia.fs.put('Site/map.png', randomBytes(600, 2))
	await anna.engine.api.setRules([rule('Site', 'hidden'), rule('Open', 'hidden')])
	await online(basia)
	const now = await told()
	expect(now.slice(0, -1).sort()).toEqual(['a', 'b', 'c'].map((name) => `Site/${name}.md is no longer shared with you.`))
	expect(now.at(-1)).toBe('Sync: you no longer have access to Open/n.md, Site/map.png. You had made changes there that weren’t sent yet. Your versions are kept in the folder .oxidian/unsaved.')
})

test('she wrote offline in a note that she may only read by now', async () => {
	await offline(basia)
	basia.fs.put('Open/n.md', 'hers\n')
	await anna.engine.api.setRules([rule('Site', 'read'), rule('Open', 'read')])
	await online(basia)
	expect(await told()).toEqual([
		'Sync: you may only read Open/n.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/Open/n.md.'
	])
})

test('a note of her own that is Private, with too much pasted into it: her version is on this device alone', async () => {
	basia.fs.put('Hers.md', '---\nprivate: true\n---\none\n')
	await world.settle()
	basia.fs.put('Hers.md', `---\nprivate: true\n---\n${'x'.repeat(5_000_000)}`)
	expect(await told()).toHaveLength(1)
	expect(basia.fs.files.has('.oxidian/unsaved/Hers.md')).toBe(true)
	expect([...anna.fs.files.keys()].filter((path) => path.includes('Hers'))).toEqual([])
})
