import { describe, expect, test } from 'bun:test';
import { changedOnlyIn, changeOf, folderVerdict, presence } from './folder-identity';
import { MemoryFs } from './memory';

describe("telling whether a store's list is this folder's", () => {
	const never = async (): Promise<{ found: number; of: number }> => {
		throw new Error('not asked');
	};

	test('an empty list, or matching ids, is this folder; another id is another folder, without listing the folder', async () => {
		expect(await folderVerdict(0, 'a', 'b', never)).toBe('ours');
		expect(await folderVerdict(5, 'SameFolder1', 'SameFolder1', never)).toBe('ours');
		expect(await folderVerdict(5, 'SameFolder1', 'OtherFolder', never)).toBe('other-folder');
		// A store from before ids, and a folder that was given one since: however many of the files are there.
		expect(await folderVerdict(5, null, 'NewFolder12', never)).toBe('other-folder');
		// And a folder that lost the id the store recorded: what took that may have taken more.
		expect(await folderVerdict(5, 'Recorded123', null, never)).toBe('other-folder');
	});

	test('where both are from before ids: adopted at half the listed files, else started over', async () => {
		const found = (n: number, of = 10) => async () => ({ found: n, of });
		expect(await folderVerdict(10, null, null, found(10))).toBe('adopt');
		expect(await folderVerdict(10, null, null, found(5))).toBe('adopt');
		expect(await folderVerdict(10, null, null, found(4))).toBe('not-here');
	});

	test("the config folder doesn't count: a ready vault brings Oxidian's own files back", () => {
		const tracked = ['.obsidian/plugins/project-oxidian/main.js', '.obsidian/community-plugins.json', 'Notes/a.md', 'Notes/b.md'];
		const readyVault = ['.obsidian/plugins/project-oxidian/main.js', '.obsidian/community-plugins.json', '.oxidian/join.json'];
		expect(presence(tracked, readyVault, '.obsidian')).toEqual({ found: 0, of: 2 });
		// Files the list never had count for nothing; letter case doesn't matter.
		expect(presence(tracked, ['notes/A.md', 'Mine/x.md', 'Mine/y.md', 'Mine/z.md'], '.obsidian')).toEqual({ found: 1, of: 2 });
		// A list of nothing but settings is counted as it is.
		expect(presence(['.obsidian/app.json'], ['.obsidian/app.json'], '.obsidian')).toEqual({ found: 1, of: 1 });
	});
});
describe('a folder that lost its id while sync ran in it', () => {
	const tracked = ['.obsidian/app.json', 'Notes/a.md', 'Notes/b.md', 'Notes/c.md'];
	const code = '.obsidian/plugins/project-oxidian';
	const change = (...onDisk: string[]) => changeOf(tracked, onDisk, '.obsidian', code);

	test('is still the one it was where at least half of what is in it was there: how much is missing says nothing', () => {
		expect(change(...tracked)).toBe('bare');
		expect(change('notes/A.md')).toBe('bare');
		expect(change('Notes/a.md', 'New.md')).toBe('bare');
		expect(change('Notes/a.md', 'New.md', 'Newer.md')).toBe('unlike');
	});

	test('was emptied where nothing is in it but settings, which Obsidian writes; with Oxidian’s code a vault is being set up there', () => {
		expect(change()).toBe('bare');
		expect(change('.obsidian/workspace.json', '.obsidian/plugins/other/main.js')).toBe('bare');
		expect(change('.obsidian/community-plugins.json', `${code}/main.js`)).toBe('unlike');
	});
});

describe('files that change only in the right folder', () => {
	const bytes = async function* (text: string) {
		yield new TextEncoder().encode(text);
	};

	test('where it isn’t, none is written, moved or removed, and all can be read', async () => {
		const files = new MemoryFs();
		files.put('a.md', 'a');
		const fs = changedOnlyIn(files, async () => {
			throw new Error('not here');
		});
		for (const change of [
			() => fs.writeText('b.md', 'b'),
			() => fs.write('b.md', bytes('b')),
			() => fs.replaceText('a.md', 'a', 'b'),
			() => fs.rename('a.md', 'b.md'),
			() => fs.remove('a.md', true)
		])
			await expect(change()).rejects.toThrow('not here');
		expect([await fs.readText('a.md'), (await fs.list()).map((e) => e.path)]).toEqual(['a', ['a.md']]);
	});

	test('one that comes over the network is asked for again once it is here', async () => {
		const files = new MemoryFs();
		let isRight = true;
		const fs = changedOnlyIn(files, async () => {
			if (!isRight) throw new Error('not here');
		});
		await fs.write('a.md', bytes('a'));
		const late = async function* () {
			yield new TextEncoder().encode('b');
			isRight = false;
		};
		await expect(fs.write('b.md', late())).rejects.toThrow('not here');
		expect((await files.list()).map((e) => e.path)).toEqual(['a.md']);
	});
});
