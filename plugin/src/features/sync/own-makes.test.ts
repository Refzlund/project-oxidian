import type { MadeBy } from '@oxidian/sync-client'
import { expect, test } from 'bun:test'
import { OwnMakes } from './own-makes'

/** Obsidian's calls that make files, as its adapter and its vault have them: each makes one, tells of it, and then returns. */
function obsidian() {
	let told: (path: string) => void = () => {}
	class Adapter {
		private async made(path: string) {
			await Promise.resolve()
			told(path)
		}
		write(path: string, _text: string) {
			return this.made(path)
		}
		writeBinary(path: string, _bytes: ArrayBuffer) {
			return this.made(path)
		}
		append(path: string, _text: string) {
			return this.made(path)
		}
		async process(path: string, change: (text: string) => string) {
			await this.made(path)
			return change('was')
		}
		copy(_from: string, to: string) {
			return this.made(to)
		}
		rename(_from: string, to: string) {
			return this.made(to)
		}
	}
	const adapter = new Adapter()
	/** When something was last written in a file, by the disk. */
	const times: Record<string, number> = {}
	const vault = {
		adapter,
		create: async (path: string, text: string) => (await vault.adapter.write(path, text), { path }),
		createBinary: (path: string, bytes: ArrayBuffer) => vault.adapter.writeBinary(path, bytes),
		copy: (file: { path: string }, to: string) => vault.adapter.copy(file.path, to),
		rename: (file: { path: string }, to: string) => vault.adapter.rename(file.path, to),
		getAbstractFileByPath: (path: string) => (times[path] === undefined ? null : { stat: { mtime: times[path] } })
	}
	return { app: { vault } as never, vault, adapter, times, onTold: (fn: typeof told) => (told = fn) }
}

test('what is made through any of the calls is made in Obsidian, by its new name; anything else by another program', async () => {
	const { app, vault, adapter, onTold } = obsidian()
	let now = 0
	const own = OwnMakes.watch(app, () => now)!
	const told: [string, MadeBy][] = []
	onTold((path) => told.push([path, own.by(path)]))
	expect(await vault.create('a.md', 'a')).toEqual({ path: 'a.md' })
	await vault.createBinary('b.png', new ArrayBuffer(1))
	await adapter.write('c.csv', 'c')
	await adapter.append('d.md', 'd')
	expect(await adapter.process('e.md', (text) => `${text} and is`)).toBe('was and is')
	await vault.copy({ path: 'a.md' }, 'a 1.md')
	await vault.rename({ path: 'x.md' }, 'f.md')
	await adapter.copy('b.png', 'In/b.png')
	await adapter.rename('Trips', 'Old')
	expect(told).toEqual(['a.md', 'b.png', 'c.csv', 'd.md', 'e.md', 'a 1.md', 'f.md', 'In/b.png', 'Old'].map((path) => [path, 'here']))
	// (With a folder that got its name, all that is in it did. What something was copied or renamed from wasn't made.)
	expect(['Old/1.md', 'Old/In/2.md', 'x.md', 'Trips/1.md', 'In/c.png', 'else.md'].map((path) => own.by(path))).toEqual(['here', 'here', 'another', 'another', 'another', 'another'])
	now = 6_000
	expect(own.by('a.md')).toBe('another')
})

test('a file that was only looked at, and not changed, was written by whoever did that', async () => {
	const { app, adapter } = obsidian()
	const own = OwnMakes.watch(app, () => 0)!
	expect(await adapter.process('a.md', (text) => text)).toBe('was')
	expect(own.by('a.md')).toBe('another')
	await adapter.process('a.md', (text) => `${text} and is`)
	expect(own.by('a.md')).toBe('here')
	await adapter.process('a.md', (text) => text)
	expect(own.by('a.md')).toBe('here')
})

test('what is written over in the seconds after that was written by another program, by the file’s own time', async () => {
	const { app, adapter, times } = obsidian()
	let now = 10_000
	const own = OwnMakes.watch(app, () => now)!
	for (const path of ['a.md', 'b.md', 'c.md']) await adapter.write(path, 'a')
	await adapter.rename('Trips', 'Old')
	// (One keeps the time that it had elsewhere; one was in a folder that got its name.)
	Object.assign(times, { 'a.md': 10_000, 'b.md': 13_000, 'c.md': 500, 'Old/1.md': 9_000 })
	now = 13_100
	expect(['a.md', 'b.md', 'c.md', 'Old/1.md'].map((path) => own.by(path))).toEqual(['here', 'another', 'here', 'here'])
})

test('an Obsidian that lacks one of them: nothing is known of who makes files, but for one that only newer ones have', () => {
	const { app, adapter } = obsidian()
	const own = OwnMakes.watch(app)
	expect(own).not.toBeNull()
	own!.stop()
	expect(Object.keys(adapter)).toEqual([])
	;(adapter as { copy?: unknown }).copy = undefined
	expect(OwnMakes.watch(app)).toBeNull()
	expect(Object.keys(adapter)).toEqual(['copy'])
})
