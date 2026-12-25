import type { DeletedBy } from '@oxidian/sync-client'
import { expect, test } from 'bun:test'
import { OwnDeletes } from './own-deletes'

/** Obsidian's calls that delete, as its adapter, its vault and its file manager have them: each deletes, tells of it, and then returns. */
function obsidian() {
	const calls: unknown[][] = []
	let told: (path: string) => void = () => {}
	class Adapter {
		fails: Error | null = null
		wait: Promise<unknown> = Promise.resolve()
		private async run(name: string, path: string, ...more: unknown[]) {
			calls.push([name, path, ...more])
			await this.wait
			if (this.fails) throw this.fails
			for (const file of path.endsWith('.md') ? [path] : [`${path}/1.md`, `${path}/In/2.md`]) told(file)
		}
		async trashSystem(path: string) {
			await this.run('trashSystem', path)
			return true
		}
		trashLocal(path: string) {
			return this.run('trashLocal', path)
		}
		rmdir(path: string, recursive: boolean) {
			return this.run('rmdir', path, recursive)
		}
		remove(path: string) {
			return this.run('remove', path)
		}
	}
	const adapter = new Adapter()
	const vault = {
		adapter,
		delete: (file: { path: string }) => vault.adapter.remove(file.path),
		trash: (file: { path: string }) => vault.adapter.trashLocal(file.path)
	}
	const fileManager = { trashFile: (file: { path: string }) => vault.trash(file) }
	return { app: { vault, fileManager } as never, vault, adapter, fileManager, calls, onTold: (fn: typeof told) => (told = fn) }
}

test('what is deleted through any of the calls is Obsidian’s own, with all that is in a folder; anything else is another program’s', async () => {
	const { app, vault, adapter, fileManager, onTold } = obsidian()
	const own = OwnDeletes.watch(app, () => 0)!
	const told: [string, DeletedBy][] = []
	onTold((path) => told.push([path, own.by(path)]))
	await adapter.rmdir('Trips', true)
	await adapter.trashSystem('Old')
	await adapter.trashLocal('a.md')
	await vault.delete({ path: 'b.md' })
	await fileManager.trashFile({ path: 'c.md' })
	const all = ['Trips/1.md', 'Trips/In/2.md', 'Old/1.md', 'Old/In/2.md', 'a.md', 'b.md', 'c.md']
	expect(told).toEqual(all.map((path) => [path, 'under way']))
	expect(all.map((path) => own.by(path))).toEqual(all.map(() => 'here'))
	expect(['Trip.md', 'Trips 2/1.md', 'a.md.md', 'else.md'].map((path) => own.by(path))).toEqual(['another', 'another', 'another', 'another'])
})

test('while a call is under way only what it deletes is its own, and for a few seconds after', async () => {
	const { app, adapter } = obsidian()
	let now = 0
	const own = OwnDeletes.watch(app, () => now)!
	let go = () => {}
	adapter.wait = new Promise<void>((done) => (go = done))
	const [first, second] = [adapter.rmdir('Trips', true), adapter.rmdir('Trips', true)]
	now = 60_000
	expect([own.by('Trips/1.md'), own.by('Work/1.md')]).toEqual(['under way', 'another'])
	// (Stuck for so long, nobody waits for it any more.)
	now = 700_000
	expect(own.by('Trips/1.md')).toBe('here')
	go()
	await Promise.all([first, second])
	now += 4_000
	expect(own.by('Trips/1.md')).toBe('here')
	now += 2_000
	expect(own.by('Trips/1.md')).toBe('another')
})

test('every caller gets what it always got: arguments, `this`, results and errors', async () => {
	const { app, adapter, calls } = obsidian()
	OwnDeletes.watch(app)
	expect(await adapter.trashSystem('a.md')).toBe(true)
	expect(await adapter.rmdir('Trips', false)).toBeUndefined()
	expect(calls).toEqual([['trashSystem', 'a.md'], ['rmdir', 'Trips', false]])
	const error = (adapter.fails = new Error('EPERM'))
	expect(await adapter.remove('b.md').catch((e: unknown) => e)).toBe(error)
})

test('one that isn’t there, or can’t be listened to: nothing is known of who deletes, and nothing was changed', async () => {
	const gone = obsidian()
	;(gone.adapter as { remove?: unknown }).remove = undefined
	expect(OwnDeletes.watch(gone.app)).toBeNull()
	expect(Object.keys(gone.adapter).sort()).toEqual(['fails', 'remove', 'wait'])
	const shut = obsidian()
	Object.freeze(shut.fileManager)
	const { delete: del, trash } = shut.vault
	expect(OwnDeletes.watch(shut.app)).toBeNull()
	expect([shut.vault.delete, shut.vault.trash, Object.hasOwn(shut.adapter, 'rmdir')]).toEqual([del, trash, false])
	await shut.adapter.rmdir('Trips', true)
	expect(shut.calls).toEqual([['rmdir', 'Trips', true]])
})

test('stopped, the calls are as they were; one that another plugin listens to by now stays below it and passes on', async () => {
	const { app, adapter, vault, calls } = obsidian()
	const had = vault.delete
	const own = OwnDeletes.watch(app, () => 0)!
	const ours = adapter.remove
	const heard: string[] = []
	adapter.remove = function (path) {
		heard.push(path)
		return ours.call(this, path)
	}
	const theirs = adapter.remove
	own.stop()
	expect([Object.hasOwn(adapter, 'rmdir'), Object.hasOwn(adapter, 'trashLocal'), vault.delete === had, adapter.remove === theirs]).toEqual([false, false, true, true])
	await adapter.remove('a.md')
	expect([heard, calls, own.by('a.md')]).toEqual([['a.md'], [['remove', 'a.md']], 'another'])
})
