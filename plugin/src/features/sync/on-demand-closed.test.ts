import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { closedAtEveryStep, HEAD, LIBRARY, onDemand, type Files, type MakeVault, type OnDemand, type Run } from '../../../../server/tests/closed-midway'
import { nodeFsOver, steppedApp } from '../../testing/adapter-steps'
import { ObsidianVaultFs } from './vault-fs'

/*
	Obsidian closed at every step of putting a stand-in in a file's place ("on demand") or the file in its stand-in's,
	through the real sync server and the plugin's own file system over Obsidian's two adapters, the desktop's and the
	phone's. At the next start each file must be whole or its stand-in here, and whole for the other person: a file
	missing or empty for a moment is no deletion and no edit.
	Kept in the plugin, as the server never imports it.
*/

/** The plugin's vault over Obsidian's on `desktop` or a phone, its events told to the engine as Obsidian's are. */
const vaultOn =
	(desktop: boolean): MakeVault =>
	(disk, power, engine) => {
		if (desktop) (globalThis as { window?: unknown }).window = { require: () => nodeFsOver(disk) }
		const told = (event: string, path: string) =>
			setTimeout(() => {
				if (power.cut) return
				if (event === 'delete') engine().fileDeleted(path)
				else if (event === 'create') engine().fileCreated(path, disk.files.get(path)?.bytes.length ?? 0)
				else engine().fileChanged(path)
			}, 1)
		return new ObsidianVaultFs(steppedApp(disk, (what) => power.step(what), told), desktop)
	}

/** The steps that change a file's own place on the disk. */
const onDisk = (steps: string[], path: string) => steps.filter((s) => !/^(un)?store /.test(s) && (s.endsWith(` ${path}`) || s.endsWith(` to ${path}`))).map((s) => s.split(' ')[0])

/** Two people, and what Arthur did to the files while Basia's Obsidian was closed. */
async function since(files: Files, gone: string[] = []): Promise<OnDemand> {
	const on = await onDemand()
	for (const [path, content] of Object.entries(files)) on.arthur.fs.put(path, content)
	for (const path of gone) on.arthur.fs.files.delete(path)
	for (let i = 0; i < 3; i++) {
		await on.arthur.engine.syncNow()
		on.world.server.advance(31_000)
	}
	return on
}

// (The desktop's file reading asks `window.require`: put back, as later test files look whether there is a window.)
const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window')
afterAll(() => {
	if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore)
	else delete (globalThis as { window?: unknown }).window
})

let on: OnDemand
beforeAll(async () => {
	on = await onDemand()
}, 60_000)
afterAll(() => on.world.stop())

for (const [platform, desktop] of [['the desktop', true], ['a phone', false]] as const)
	describe(`closed at every step, on ${platform}`, () => {
		test('of freeing the space of each kind of file: nothing is deleted or emptied for anyone', async () => {
			const { faults, steps } = await closedAtEveryStep(on, on.whole, (run) => run.engine.evictIdle(0), LIBRARY, vaultOn(desktop))
			expect(faults).toEqual([])
			// It was closed with the picture gone, and with the note emptied.
			expect(onDisk(steps, 'Library/plan.png')).toEqual(['remove', 'rename'])
			expect(onDisk(steps, 'Library/Dune.md')).toEqual(['empty', 'fill'])
		}, 120_000)

		test('of opening each stand-in: nothing is deleted, emptied or doubled for anyone', async () => {
			const open = async (run: Run) => {
				for (const path of run.engine.placeholders()) await run.engine.downloadNow(path)
			}
			const { faults, steps } = await closedAtEveryStep(on, on.freed, open, LIBRARY, vaultOn(desktop))
			expect(faults).toEqual([])
			expect(onDisk(steps, 'Library/plan.png')).toEqual(['remove', 'rename'])
			expect(onDisk(steps, 'Library/Dune.md')).toEqual(['empty', 'fill'])
		}, 120_000)

		for (const [what, files, gone] of [
			['of new files arriving as stand-ins', { 'Library/new.png': new Uint8Array(50_000).fill(7), 'Library/New.md': '---\nstatus: new\n---\nIts body.\n' }, []],
			['of the properties of a stand-in changing elsewhere', { 'Library/Dune.md': HEAD.replace('5', '4') + 'A long review of the book.\n' }, []],
			['of stand-ins deleted elsewhere going here too', {}, ['Library/plan.png', 'Library/Dune.md', 'Library/Plain.md']]
		] as [string, Files, string[]][])
			test(`${what}: nothing is lost, and no empty file goes up`, async () => {
				const on = await since(files, gone)
				const all = Object.fromEntries(Object.entries({ ...LIBRARY, ...files }).filter(([path]) => !gone.includes(path)))
				const { faults, steps } = await closedAtEveryStep(on, on.freed, null, all, vaultOn(desktop))
				await on.world.stop()
				expect(faults).toEqual([])
				expect([...Object.keys(files), ...gone].filter((path) => !onDisk(steps, path).length)).toEqual([])
			}, 120_000)
	})
