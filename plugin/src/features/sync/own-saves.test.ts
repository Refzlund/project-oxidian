import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { OwnSaves } from './own-saves'

const had = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeAll(() => void Object.assign(globalThis, { window: { setTimeout } }))
// (The next file's tests run in the same process, and go by whether there is one.)
afterAll(() => {
	if (had) Object.defineProperty(globalThis, 'window', had)
	else delete (globalThis as { window?: unknown }).window
})

let files: Record<string, string>
let views: { file: { path: string }; lastSavedData: string }[]
let vault: { adapter: { process(path: string, change: (text: string) => string): Promise<string>; write(path: string, text: string): Promise<void> }; modify(file: { path: string }, text: string): Promise<void> }
let own: OwnSaves
let now: number
/** Called as Obsidian tells of a change: before the call that made it has returned. */
let told: (path: string) => unknown

beforeEach(() => {
	files = { 'a.md': 'one\n' }
	views = []
	now = 1_000
	told = () => {}
	vault = {
		adapter: {
			async process(path, change) {
				files[path] = change(files[path])
				told(path)
				await Bun.sleep(10)
				return files[path]
			},
			async write(path, text) {
				files[path] = text
				told(path)
				await Bun.sleep(1)
			}
		},
		// (As Obsidian's own does.)
		modify: ({ path }, text) => vault.adapter.write(path, text)
	}
	const workspace = { iterateAllLeaves: (each: (leaf: unknown) => void) => views.forEach((view) => each({ view })) }
	own = OwnSaves.watch({ vault, workspace } as never, () => now)!
})

test('what was read and written in one step is known by its text, also as Obsidian tells of it before the call has returned', async () => {
	let asked: Promise<unknown> | undefined
	told = (path) => (asked = own.saved(path, files[path]))
	expect(await vault.adapter.process('a.md', (text) => `${text}two\n`)).toBe('one\ntwo\n')
	expect(await asked).toBe('in step')
	expect(await own.saved('b.md', 'one\ntwo\n')).toBeNull()
	// Another program writes into it right after that.
	expect(await own.saved('a.md', 'one\nthree\n')).toBeNull()
})

test('line breaks of the other kind and the mark at its start are the same text', async () => {
	files['a.md'] = '\uFEFFone\r\n'
	await vault.adapter.process('a.md', (text) => `${text}two\r\n`)
	expect(await own.saved('a.md', 'one\ntwo\n')).toBe('in step')
})

test('a look that finds something else in the file, and changes nothing, saved nothing: what is there is still whoever’s it was', async () => {
	// Another program writes into it, and sync would write only over what it knows, as on a phone.
	files['a.md'] = 'its older text\n'
	const swap = (now: string) => (now === 'one\n' ? 'hers\n' : now)
	expect(await vault.adapter.process('a.md', swap)).toBe('its older text\n')
	expect(await own.saved('a.md', 'its older text\n')).toBeNull()
	// A plugin's own save is no better known by it.
	await vault.modify({ path: 'a.md' }, 'a plugin\n')
	await vault.adapter.process('a.md', swap)
	expect(await own.saved('a.md', 'a plugin\n')).toBe('by a plugin')
	files['a.md'] = 'one\n'
	expect(await vault.adapter.process('a.md', swap)).toBe('hers\n')
	expect(await own.saved('a.md', 'hers\n')).toBe('in step')
})

test('a view that saves what it shows knows it all; a plugin that calls that has read the file before', async () => {
	views.push({ file: { path: 'a.md' }, lastSavedData: 'typed\n' })
	await vault.modify({ path: 'a.md' }, 'typed\n')
	expect(await own.saved('a.md', 'typed\n')).toBe('in step')
	await vault.modify({ path: 'a.md' }, 'a plugin\n')
	expect(await own.saved('a.md', 'a plugin\n')).toBe('by a plugin')
	// (Not another file’s view.)
	await vault.modify({ path: 'b.md' }, 'typed\n')
	expect(await own.saved('b.md', 'typed\n')).toBe('by a plugin')
	await vault.adapter.write('c.md', 'written\n')
	expect(await own.saved('c.md', 'written\n')).toBe('by a plugin')
})

test('a view of another plugin’s that fails as it’s asked: what is saved is saved all the same, and the error is told as Oxidian’s', async () => {
	const [errors, { error }] = [[] as unknown[][], console]
	console.error = (...of) => void errors.push(of)
	try {
		for (const view of [undefined, { file: null }, { get file(): never { throw new Error('not ready') } }]) {
			views = [view] as never
			files['a.md'] = ''
			await vault.modify({ path: 'a.md' }, 'a plugin\n')
			expect([files['a.md'], await own.saved('a.md', 'a plugin\n')]).toEqual(['a plugin\n', 'by a plugin'])
		}
	} finally {
		console.error = error
	}
	expect(errors.map(([what, e]) => [String(what).startsWith('Oxidian: '), String(e)])).toEqual([[true, 'Error: not ready']])
})

test('of what was saved, not the texts are kept: many long ones take no room', async () => {
	const long = 'a line of a long note\n'.repeat(5_000)
	for (let i = 0; i < 200; i++) await vault.modify({ path: `${i}.md` }, long + i)
	expect(JSON.stringify([...(own as unknown as { saves: Map<string, unknown> }).saves]).length).toBeLessThan(50_000)
	expect([await own.saved('7.md', `${long}7`), await own.saved('7.md', `${long}8`)]).toEqual(['by a plugin', null])
})

test('nothing is kept for long, and nothing once it’s stopped', async () => {
	await vault.adapter.process('a.md', () => 'two\n')
	now += 20_000
	await vault.adapter.process('b.md', () => 'three\n')
	expect(await own.saved('a.md', 'two\n')).toBeNull()
	expect(await own.saved('b.md', 'three\n')).toBe('in step')
	own.stop()
	await vault.adapter.process('b.md', () => 'four\n')
	expect([await own.saved('b.md', 'three\n'), await own.saved('b.md', 'four\n')]).toEqual([null, null])
})

test('an Obsidian without these calls: nothing is known', () => {
	expect(OwnSaves.watch({ vault: { adapter: {} }, workspace: {} } as never)).toBeNull()
})
