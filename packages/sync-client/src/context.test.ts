import { expect, test } from 'bun:test'
import { deviceFilesOf } from '@oxidian/paths'
import { moveToUnsaved, unsavedCopy, willSync, type Ctx, type PathScope } from './context'
import { MemoryFs, MemoryStore } from './memory'

/** A vault with a code project (a folder holding `.git`) and the person's own per-device folder. */
const scope: PathScope = {
	configDir: '.obsidian',
	exclusions: ['Archive'],
	gitRepos: ['Code/tool'],
	deviceFiles: deviceFilesOf('.obsidian', ['Private'])
}

test('sync sends an ordinary note, and leaves out git repositories, per-device files and exclusions', () => {
	expect(willSync(scope, 'Notes/plan.md')).toBe(true)
	expect(willSync(scope, 'Code/tool/README.md')).toBe(false)
	expect(willSync(scope, 'Private/diary.md')).toBe(false)
	expect(willSync(scope, 'Archive/old.md')).toBe(false)
	expect(willSync(scope, '.oxidian/state.md')).toBe(false)
})

test('a change the server never took goes beside earlier ones, and one saved again while it is moved is kept as well', async () => {
	const fs = new MemoryFs()
	const store = new MemoryStore()
	const hashFile = async (path: string) => ({ hash: fs.text(path)!, size: 0, chunks: [] })
	const ctx = { fs, store, transfers: { hashFile } } as unknown as Ctx
	const move = async (text: string) => {
		fs.put('Notes/a.b.txt', text)
		return moveToUnsaved(ctx, 'Notes/a.b.txt', text, (await fs.stat('Notes/a.b.txt'))!)
	}
	expect([await move('one'), await move('two'), await move('one')]).toEqual(['.oxidian/unsaved/Notes/a.b.txt', '.oxidian/unsaved/Notes/a.b 2.txt', '.oxidian/unsaved/Notes/a.b.txt'])
	expect(await fs.stat('Notes/a.b.txt')).toBeNull()

	// Read as `two`, which is kept already; saved again before it was moved.
	fs.put('Notes/a.b.txt', 'two')
	const seen = (await fs.stat('Notes/a.b.txt'))!
	fs.put('Notes/a.b.txt', 'three!')
	expect(await moveToUnsaved(ctx, 'Notes/a.b.txt', 'two', seen)).toBe('.oxidian/unsaved/Notes/a.b 3.txt')
	expect(fs.text('.oxidian/unsaved/Notes/a.b 3.txt')).toBe('three!')
	// A folder's dot is no extension.
	expect((await unsavedCopy(ctx, 'v1.2/LICENSE', async () => false)).copy).toBe('.oxidian/unsaved/v1.2/LICENSE')
	fs.put('.oxidian/unsaved/v1.2/LICENSE', 'x')
	expect((await unsavedCopy(ctx, 'v1.2/LICENSE', async () => false)).copy).toBe('.oxidian/unsaved/v1.2/LICENSE 2')
})
