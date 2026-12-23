import { afterEach, describe, expect, test } from 'bun:test'
import { MemoryFs, type EngineEvents } from '@oxidian/sync-client'
import { online, World, type TestDevice } from '../../../../server/tests/harness'
import { steppedApp } from '../../testing/adapter-steps'
import { ObsidianVaultFs } from './vault-fs'

/*
	A Git repository in the vault is Git's to sync, never ours, also a worktree or a submodule, whose `.git` is a file. Through the
	real sync server and the plugin's own look at the disk, with the files' events told as Obsidian tells them: never of a `.git`,
	which is hidden.
*/

/** What Git writes into the `.git` file of a worktree. */
const POINTER = 'gitdir: C:/Work/app/.git/worktrees/tree\n'

let world: World
afterEach(() => world.stop())

/** Ada's laptop runs the plugin's own file system, over a disk in memory; her phone has no repository of its own. */
async function two(files: Record<string, string> = {}): Promise<{ laptop: TestDevice; phone: TestDevice; asked: EngineEvents['paused'][] }> {
	world = new World()
	const disk = new MemoryFs()
	for (const [path, text] of Object.entries(files)) disk.put(path, text)
	const app = steppedApp(disk, async () => {})
	const laptop = await world.setup('Ada', { fs: new ObsidianVaultFs(app, false) as unknown as MemoryFs })
	// (The tests write to the disk itself, as Git does.)
	laptop.fs = disk
	const asked: EngineEvents['paused'][] = []
	laptop.engine.on('paused', (question) => asked.push(question))
	await online(laptop)
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Ada', "Ada's phone")
	await online(phone)
	await world.settle(2)
	return { laptop, phone, asked }
}

/** Written by another program, and told of by Obsidian. */
function write(device: TestDevice, path: string, text: string): void {
	const there = device.fs.files.has(path)
	device.fs.put(path, text)
	if (there) device.engine.fileChanged(path)
	else device.engine.fileCreated(path, text.length)
}

const pathsOn = (device: TestDevice, folder: string) => [...device.fs.files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort()
const code = (folder: string, n: number, from = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${from + i}.ts`, `export const n = ${from + i}\n`]))

describe('a Git repository whose .git is a file', () => {
	test("a worktree's and a submodule's files stay on their device", async () => {
		const { laptop, phone } = await two({
			'Plan.md': '# Plan\n',
			'.git/HEAD': 'ref: refs/heads/main\n',
			'Trees/fix/.git': POINTER,
			'Trees/fix/src/a.ts': 'export {}\n',
			'Lib/part/.git': 'gitdir: ../../.git/modules/part\n',
			'Lib/part/b.ts': 'export {}\n',
			'Lib/readme.md': 'Parts\n'
		})
		// (A vault that is a repository itself syncs, all but its own `.git`.)
		expect([...phone.fs.files.keys()].filter((path) => !path.startsWith('.oxidian')).sort()).toEqual(['Lib/readme.md', 'Plan.md'])
		write(laptop, 'Trees/fix/src/a.ts', 'export const a = 1\n')
		await world.settle(2)
		expect(pathsOn(phone, 'Trees')).toEqual([])
	})

	test('one made while Obsidian runs sends nothing, though its files are told of before the next look at the vault', async () => {
		const { laptop, phone } = await two()
		laptop.fs.put('Tree/.git', POINTER)
		for (const [path, text] of Object.entries(code('Tree', 5))) write(laptop, path, text)
		laptop.fs.put('Clone/.git/HEAD', 'ref: refs/heads/main\n')
		for (const [path, text] of Object.entries(code('Clone/src', 5))) write(laptop, path, text)
		await laptop.engine.idle()
		await phone.engine.syncNow()
		expect([...pathsOn(phone, 'Tree'), ...pathsOn(phone, 'Clone')]).toEqual([])
		await world.settle(2)
		write(laptop, 'Tree/late.ts', 'export {}\n')
		await world.settle(2)
		expect([...pathsOn(phone, 'Tree'), ...pathsOn(phone, 'Clone')]).toEqual([])
	})

	test('its .git copied in after the first files, the rest stay here, and those that went are left as they are, without a question', async () => {
		const { laptop, phone, asked } = await two({ 'Plan.md': '# Plan\n' })
		const first = code('Copy', 30)
		for (const [path, text] of Object.entries(first)) write(laptop, path, text)
		await world.settle(2)
		expect(pathsOn(phone, 'Copy')).toEqual(Object.keys(first).sort())

		laptop.fs.put('Copy/.git', POINTER)
		for (const [path, text] of Object.entries(code('Copy', 30, 30))) write(laptop, path, text)
		await laptop.engine.idle()
		await world.settle(3)
		expect(pathsOn(phone, 'Copy')).toEqual(Object.keys(first).sort())
		expect(pathsOn(laptop, 'Copy')).toHaveLength(61)
		expect(asked).toEqual([])
	})

	test('a synced folder that becomes one stops syncing here, with nothing deleted anywhere; once it is none, it syncs again', async () => {
		const { laptop, phone, asked } = await two({ 'Plan.md': '# Plan\n', ...code('App', 30) })
		laptop.fs.put('App/.git', POINTER)
		await world.settle(2)
		write(laptop, 'App/0.ts', 'changed on the laptop\n')
		write(phone, 'App/1.ts', 'changed on the phone\n')
		await phone.fs.remove('App/2.ts', false)
		phone.engine.fileDeleted('App/2.ts')
		await world.settle(2)
		expect([laptop.fs.text('App/0.ts'), laptop.fs.text('App/1.ts'), laptop.fs.text('App/2.ts')]).toEqual(['changed on the laptop\n', 'export const n = 1\n', 'export const n = 2\n'])
		expect([phone.fs.text('App/0.ts'), phone.fs.text('App/1.ts')]).toEqual(['export const n = 0\n', 'changed on the phone\n'])
		expect(pathsOn(phone, 'App')).toHaveLength(29)
		expect(asked).toEqual([])

		laptop.fs.files.delete('App/.git')
		await world.settle(2)
		expect(phone.fs.text('App/0.ts')).toBe('changed on the laptop\n')
		expect(laptop.fs.text('App/1.ts')).toBe('export const n = 1\n')
		write(phone, 'App/1.ts', 'changed again\n')
		await world.settle(2)
		expect(laptop.fs.text('App/1.ts')).toBe('changed again\n')
		expect(asked).toEqual([])
	})
})
