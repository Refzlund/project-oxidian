import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * The Sharing view's Private marks on files and folders, with three people. Like the rules tests, each leak check
 * searches every byte the server sent to the people who mustn't see something.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	for (const d of [basia, carl]) await online(d);
	await world.settle();
});

afterAll(() => world.stop());

const sentTo = (d: TestDevice) => sentText(world, d);
const has = (d: TestDevice, path: string) => d.fs.files.has(path);
const idOf = (d: TestDevice, path: string) => (d.store.data.get(`tree:${path}`) as { fileId: string } | undefined)?.fileId ?? '';

/** Renames a folder on a device's disk and reports it as Obsidian does: the folder, then each file in it. */
async function renameFolder(d: TestDevice, from: string, to: string): Promise<void> {
	const inside = [...d.fs.files.keys()].filter((p) => p.startsWith(from + '/'));
	for (const p of inside) await d.fs.rename(p, to + p.slice(from.length));
	d.engine.folderRenamed(from, to);
	for (const p of inside) d.engine.fileRenamed(p, to + p.slice(from.length));
}

describe('folders', () => {
	test("a private folder hides the owner's files in it at once, and new ones never leave", async () => {
		arthur.fs.put('Journal/Monday.md', 'monday was fine\n');
		await world.settle();
		expect(basia.fs.text('Journal/Monday.md')).toBe('monday was fine\n');

		await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
		await world.settle(2, false);
		expect(has(basia, 'Journal/Monday.md')).toBe(false);
		expect(has(carl, 'Journal/Monday.md')).toBe(false);

		arthur.fs.put('Journal/Tuesday.md', 'tuesday the word is papaya\n');
		arthur.fs.put('Journal/Deep/Wednesday.md', 'wednesday the word is guava\n');
		await world.settle();
		for (const d of [basia, carl]) {
			expect(has(d, 'Journal/Tuesday.md')).toBe(false);
			expect(sentTo(d)).not.toContain('papaya');
			expect(sentTo(d)).not.toContain('guava');
		}
	});

	test('the mark matches the folder in any letter case', async () => {
		await arthur.engine.api.setPathSetting('folder', 'cases', 'hidden');
		arthur.fs.put('Cases/Shouting.md', 'the word is lychee\n');
		await world.settle();
		expect(has(basia, 'Cases/Shouting.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('lychee');
	});

	test("a file moved into a private folder is hidden at once; moved out, it's shared after the wait", async () => {
		arthur.fs.put('Loose.md', 'loose note\n');
		await world.settle();
		expect(basia.fs.text('Loose.md')).toBe('loose note\n');
		await arthur.fs.rename('Loose.md', 'Journal/Loose.md');
		arthur.engine.fileRenamed('Loose.md', 'Journal/Loose.md');
		await world.settle(2, false);
		expect(has(basia, 'Loose.md')).toBe(false);
		expect(has(basia, 'Journal/Loose.md')).toBe(false);

		await arthur.fs.rename('Journal/Loose.md', 'Loose.md');
		arthur.engine.fileRenamed('Journal/Loose.md', 'Loose.md');
		await world.settle(2, false);
		expect(has(basia, 'Loose.md')).toBe(false);
		await world.settle();
		expect(basia.fs.text('Loose.md')).toBe('loose note\n');
	});

	test('renaming the folder takes its mark along: nothing opens up, not even after the wait', async () => {
		await renameFolder(arthur, 'Journal', 'Diary');
		await world.settle();
		expect(arthur.fs.text('Diary/Tuesday.md')).toContain('papaya');
		for (const d of [basia, carl]) {
			expect(has(d, 'Diary/Tuesday.md')).toBe(false);
			expect(has(d, 'Diary/Deep/Wednesday.md')).toBe(false);
			expect(sentTo(d)).not.toContain('papaya');
			expect(sentTo(d)).not.toContain('guava');
		}
		const settings = await arthur.engine.api.pathSettings();
		expect(settings).toContainEqual({ kind: 'folder', target: 'Diary', level: 'hidden' });
		expect(settings.some((x) => x.target === 'Journal')).toBe(false);
	});

	test('a mark on a folder with nothing in it covers the first file made there', async () => {
		await arthur.engine.api.setPathSetting('folder', 'Empty', 'hidden');
		arthur.fs.put('Empty/First.md', 'the word is quince\n');
		await world.settle();
		expect(has(basia, 'Empty/First.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('quince');
	});

	test('clearing the mark shares the folder only after the wait', async () => {
		await arthur.engine.api.setPathSetting('folder', 'Diary', null);
		await world.settle(2, false);
		expect(has(basia, 'Diary/Tuesday.md')).toBe(false);
		await world.settle();
		expect(basia.fs.text('Diary/Tuesday.md')).toContain('papaya');
	});
});

describe('clashes', () => {
	test("Basia can make a folder with the name of Arthur's private folder; nothing tells her it exists", async () => {
		arthur.fs.put('Lawyer/Letter.md', 'the word is tamarind\n');
		await arthur.engine.api.setPathSetting('folder', 'Lawyer', 'hidden');
		await world.settle();
		expect(has(basia, 'Lawyer/Letter.md')).toBe(false);

		basia.fs.put('Lawyer/Mine.md', 'basia files here\n');
		await world.settle();
		// Hers is synced and shared as she chose; she was never refused and was never sent Arthur's.
		expect(basia.engine.fileIdOf('Lawyer/Mine.md')).toBeTruthy();
		expect(carl.fs.text('Lawyer/Mine.md')).toBe('basia files here\n');
		expect(sentTo(basia)).not.toContain('tamarind');
		expect(sentTo(basia)).not.toContain('Letter.md');
		// Arthur sees both in one folder: his stays private, hers is hers.
		expect(arthur.fs.text('Lawyer/Mine.md')).toBe('basia files here\n');
		expect(arthur.fs.text('Lawyer/Letter.md')).toBe('the word is tamarind\n');
	});

	test('two files at the same path inside it: each person sees theirs, Arthur sees hers with her name', async () => {
		basia.fs.put('Lawyer/Letter.md', 'basia letter\n');
		await world.settle();
		expect(basia.fs.text('Lawyer/Letter.md')).toBe('basia letter\n');
		expect(arthur.fs.text('Lawyer/Letter.md')).toBe('the word is tamarind\n');
		expect(arthur.fs.text('Lawyer/Letter (Basia).md')).toBe('basia letter\n');
		expect(sentTo(basia)).not.toContain('tamarind');
	});

	test("Arthur's folder mark doesn't touch Basia's files in that folder", async () => {
		expect(carl.fs.text('Lawyer/Mine.md')).toBe('basia files here\n');
		expect(carl.fs.text('Lawyer/Letter.md')).toBe('basia letter\n');
	});
});

describe('files', () => {
	test('a file mark hides one file at once and follows it through a rename', async () => {
		arthur.fs.put('Pics/scan.png', 'PNG passport-mark-bytes');
		arthur.fs.put('Notes/Plan.md', 'the plan is fig\n');
		await world.settle();
		expect(basia.fs.text('Notes/Plan.md')).toBe('the plan is fig\n');

		await arthur.engine.api.setPathSetting('file', idOf(arthur, 'Notes/Plan.md'), 'hidden');
		await world.settle(2, false);
		expect(has(basia, 'Notes/Plan.md')).toBe(false);

		await arthur.fs.rename('Notes/Plan.md', 'Notes/Renamed plan.md');
		arthur.engine.fileRenamed('Notes/Plan.md', 'Notes/Renamed plan.md');
		arthur.fs.put('Notes/Renamed plan.md', 'the plan is fig\nand date\n');
		await world.settle();
		expect(has(basia, 'Notes/Renamed plan.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('and date');
	});

	test('any file type can be marked', async () => {
		await arthur.engine.api.setPathSetting('file', idOf(arthur, 'Pics/scan.png'), 'hidden');
		await world.settle();
		expect(has(basia, 'Pics/scan.png')).toBe(false);
	});

	test("nobody can mark someone else's file, or the settings folder", async () => {
		const basiasId = idOf(basia, 'Lawyer/Mine.md');
		const refused = async (p: Promise<unknown>) => {
			try {
				await p;
				return null;
			} catch (e) {
				return e instanceof SyncError ? e.code : String(e);
			}
		};
		expect(await refused(arthur.engine.api.setPathSetting('file', basiasId, 'hidden'))).toBe('forbidden');
		expect(await refused(arthur.engine.api.setPathSetting('folder', '.obsidian', 'hidden'))).toBe('bad-request');
		expect(await refused(arthur.engine.api.setPathSetting('folder', '.obsidian/plugins', 'hidden'))).toBe('bad-request');
		arthur.fs.put('.obsidian/snippets/look.css', 'body {}');
		await world.settle();
		const snippet = idOf(arthur, '.obsidian/snippets/look.css');
		expect(snippet).toBeTruthy();
		expect(await refused(arthur.engine.api.setPathSetting('file', snippet, 'hidden'))).toBe('bad-request');
		expect(carl.fs.text('Lawyer/Mine.md')).toBe('basia files here\n');
	});
});

describe('the tree', () => {
	test("lists only what the reader can see, with the owner's reasons on their own files", async () => {
		const own = await arthur.engine.api.sharingTree();
		const letter = own.entries.find((e) => e.path === 'Lawyer/Letter.md')!;
		expect(letter.owner).toBe(arthur.info.personId);
		expect(letter.mine?.settings).toEqual([{ kind: 'folder', target: 'Lawyer', level: 'hidden' }]);
		expect(letter.mine?.access.map((a) => a.level)).toEqual(['hidden', 'hidden']);
		const hers = own.entries.find((e) => e.path === 'Lawyer/Letter (Basia).md')!;
		expect(hers.owner).toBe(basia.info.personId);
		expect(hers.level).toBe('edit');
		expect(hers.mine).toBeUndefined();
		expect(own.settings).toContainEqual({ kind: 'folder', target: 'Lawyer', level: 'hidden' });

		const theirs = await basia.engine.api.sharingTree();
		const paths = theirs.entries.map((e) => e.path);
		expect(paths).toContain('Lawyer/Letter.md');
		expect(theirs.entries.find((e) => e.path === 'Lawyer/Letter.md')?.owner).toBe(basia.info.personId);
		expect(paths).not.toContain('Notes/Renamed plan.md');
		expect(paths).not.toContain('Pics/scan.png');
		expect(theirs.settings).toEqual([]);
	});

	test('a note with Private: true says so', async () => {
		arthur.fs.put('Secret.md', '---\nPrivate: true\n---\nsh\n');
		await world.settle();
		const own = await arthur.engine.api.sharingTree();
		expect(own.entries.find((e) => e.path === 'Secret.md')?.mine?.property).toBe(true);
	});

	test("the owner's matching rules are named", async () => {
		await arthur.engine.api.setRules([{ id: 'fam', filter: 'file.inFolder("Family")', who: 'everyone', level: 'read' }]);
		arthur.fs.put('Family/Rules.md', 'be kind\n');
		await world.settle();
		const own = await arthur.engine.api.sharingTree();
		expect(own.entries.find((e) => e.path === 'Family/Rules.md')?.mine?.rules).toEqual(['fam']);
		await arthur.engine.api.setRules([]);
	});
});

const refusal = async (p: Promise<unknown>) => {
	try {
		await p;
		return null;
	} catch (e) {
		return e instanceof SyncError ? e.code : String(e);
	}
};

describe('edges a review found', () => {
	test('a folder named with letters beyond ASCII is matched in any case too', async () => {
		arthur.fs.put('Økonomi/Budget.md', 'the word is rambutan\n');
		await world.settle();
		expect(basia.fs.text('Økonomi/Budget.md')).toBe('the word is rambutan\n');
		await arthur.engine.api.setPathSetting('folder', 'økonomi', 'hidden');
		await world.settle(2, false);
		expect(has(basia, 'Økonomi/Budget.md')).toBe(false);
		arthur.fs.put('Økonomi/Budget.md', 'the word is rambutan\nand salak\n');
		await world.settle();
		expect(sentTo(basia)).not.toContain('salak');
	});

	test('a picture named with letters beyond ASCII, embedded only in a private note, stays private', async () => {
		arthur.fs.put('Pics/Pas Ødegaard.png', 'PNG odegaard-passport-bytes');
		arthur.fs.put('Passport.md', '---\nPrivate: true\n---\n![[Pas Ødegaard.png]]\n![[Pics/Pas Ødegaard.png]]\n');
		await world.settle();
		expect(has(basia, 'Pics/Pas Ødegaard.png')).toBe(false);
		expect(sentTo(basia)).not.toContain('odegaard-passport-bytes');
	});

	test("a mark hides a note whose frontmatter can't be read", async () => {
		arthur.fs.put('Breaks.md', 'plain\n');
		await world.settle();
		arthur.fs.put('Breaks.md', '---\na: [unclosed\n---\nplain\n');
		await world.settle();
		// The premise: a note that stops parsing keeps the level it had, so Basia still has it.
		expect(basia.fs.text('Breaks.md')).toContain('unclosed');
		await arthur.engine.api.setPathSetting('file', idOf(arthur, 'Breaks.md'), 'hidden');
		await world.settle(2, false);
		expect(has(basia, 'Breaks.md')).toBe(false);
		arthur.fs.put('Breaks.md', '---\na: [unclosed\n---\nplain durian\n');
		await world.settle();
		expect(sentTo(basia)).not.toContain('durian');
	});

	test("a folder's mark that moves ahead of its files keeps them private until they follow", async () => {
		arthur.fs.put('Vault1/A.md', 'the word is longan\n');
		await arthur.engine.api.setPathSetting('folder', 'Vault1', 'hidden');
		await world.settle();
		// The folder op alone, as when its files' renames never arrive.
		const [moved] = await arthur.engine.api.commit([{ op: 'folder', from: 'Vault1', to: 'Vault2' }]);
		expect(moved.ok).toBe(true);
		await world.settle();
		expect(has(basia, 'Vault1/A.md')).toBe(false);
		// The stranded file is worked out again when its owner's edit changes its facts (a tag), past the 30 seconds:
		// still private.
		arthur.fs.put('Vault1/A.md', 'the word is longan\nand pulasan #fruit\n');
		await world.settle();
		expect(has(basia, 'Vault1/A.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('longan');
		expect(sentTo(basia)).not.toContain('pulasan');
		const marks = await arthur.engine.api.pathSettings();
		expect(marks.some((m) => m.target === 'Vault2')).toBe(true);
		expect(marks.some((m) => m.target === 'Vault1')).toBe(false);

		// Once the file follows, the old place's mark goes: a new file there is shared as usual.
		await arthur.fs.rename('Vault1/A.md', 'Vault2/A.md');
		arthur.engine.fileRenamed('Vault1/A.md', 'Vault2/A.md');
		await world.settle();
		expect(has(basia, 'Vault2/A.md')).toBe(false);
		arthur.fs.put('Vault1/Later.md', 'open again\n');
		await world.settle();
		expect(basia.fs.text('Vault1/Later.md')).toBe('open again\n');
	});

	test('renaming a folder in letter case only, then elsewhere, keeps it private', async () => {
		arthur.fs.put('Casey/A.md', 'the word is jabuticaba\n');
		await arthur.engine.api.setPathSetting('folder', 'Casey', 'hidden');
		await world.settle();
		await renameFolder(arthur, 'Casey', 'casey');
		await world.settle();
		expect(await arthur.engine.api.pathSettings()).toContainEqual({ kind: 'folder', target: 'casey', level: 'hidden' });
		await renameFolder(arthur, 'casey', 'Moved on');
		await world.settle();
		expect(has(basia, 'Moved on/A.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('jabuticaba');
		expect(await arthur.engine.api.pathSettings()).toContainEqual({ kind: 'folder', target: 'Moved on', level: 'hidden' });
	});

	test('a folder renamed while the server is out of reach takes its mark along once it is back', async () => {
		arthur.fs.put('Away/A.md', 'the word is mamey\n');
		await arthur.engine.api.setPathSetting('folder', 'Away', 'hidden');
		await world.settle();
		const commit = arthur.engine.api.commit;
		arthur.engine.api.commit = async () => {
			throw new Error('offline');
		};
		try {
			await renameFolder(arthur, 'Away', 'Back');
			await world.settle(2, false);
		} finally {
			arthur.engine.api.commit = commit;
		}
		// Back online: the pass sends the folder's move before the scan uploads anything at the new place.
		await world.settle();
		expect(arthur.fs.text('Back/A.md')).toBe('the word is mamey\n');
		expect(has(basia, 'Back/A.md')).toBe(false);
		expect(sentTo(basia)).not.toContain('mamey');
		expect(await arthur.engine.api.pathSettings()).toContainEqual({ kind: 'folder', target: 'Back', level: 'hidden' });
	});

	test("someone else's file the caller can't see is answered as not found", async () => {
		basia.fs.put('Hush.md', '---\nPrivate: true\n---\nhush\n');
		await world.settle();
		expect(has(arthur, 'Hush.md')).toBe(false);
		expect(await refusal(arthur.engine.api.setPathSetting('file', idOf(basia, 'Hush.md'), 'hidden'))).toBe('not-found');
	});

	test("two removed people's marks on folders of the same name both survive the hand-over", async () => {
		const dana = await world.join(await arthur.engine.api.invite('person'), 'Dana', "Dana's laptop", 'Dana');
		const eve = await world.join(await arthur.engine.api.invite('person'), 'Eve', "Eve's laptop", 'Eve');
		for (const d of [dana, eve]) await online(d);
		await world.settle();
		await dana.engine.api.setPathSetting('folder', 'Same', 'hidden');
		await eve.engine.api.setPathSetting('folder', 'Same', 'hidden');
		dana.fs.put('Same/D.md', 'the word is sapodilla\n');
		eve.fs.put('Same/E.md', 'the word is soursop\n');
		arthur.fs.put('Same/Mine.md', 'arthur shares this\n');
		await world.settle();
		for (const d of [dana, eve]) {
			await arthur.engine.api.removePerson(d.info.personId);
			d.online = false;
			await d.engine.stop();
		}
		await world.settle();
		expect(has(carl, 'Same/D.md')).toBe(false);
		expect(has(carl, 'Same/E.md')).toBe(false);
		expect(sentTo(carl)).not.toContain('sapodilla');
		expect(sentTo(carl)).not.toContain('soursop');
		// The handed-over marks cover only the files that came with them; Arthur's own file there stays shared.
		expect(carl.fs.text('Same/Mine.md')).toBe('arthur shares this\n');
		expect((await arthur.engine.api.pathSettings()).some((m) => m.target === 'Same')).toBe(false);
	});
});

describe('people', () => {
	test("a removed person's marks go to the admin who takes over, and keep their files private", async () => {
		await basia.engine.api.setPathSetting('folder', 'Basia private', 'hidden');
		basia.fs.put('Basia private/Note.md', 'the word is mangosteen\n');
		await world.settle();
		expect(arthur.fs.text('Basia private/Note.md')).toBeUndefined();
		expect(has(carl, 'Basia private/Note.md')).toBe(false);
		await arthur.engine.api.removePerson(basia.info.personId);
		basia.online = false;
		await basia.engine.stop();
		await world.settle();
		expect(has(carl, 'Basia private/Note.md')).toBe(false);
		expect(sentTo(carl)).not.toContain('mangosteen');
		// Still in force for her former files, but not one of Arthur's own marks to switch off.
		expect((await arthur.engine.api.pathSettings()).some((m) => m.target === 'Basia private')).toBe(false);
	});
});
