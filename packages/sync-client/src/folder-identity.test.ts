import { describe, expect, test } from 'bun:test';
import { folderVerdict, presence } from './folder-identity';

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
