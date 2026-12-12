import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { offline, online, World, type TestDevice } from './harness';

/**
 * On demand, the hard cases (selective sync wave 2, review fixes). Placeholders share content all the time (every
 * image placeholder is empty, so is every note without frontmatter), so a placeholder moved while the vault wasn't
 * watching must never read as "delete the real file, upload the placeholder as a new one".
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	await world.settle();
	await phone.engine.setDeviceMode('Lib', 'demand');
});

afterAll(() => world.stop());

const has = (d: TestDevice, path: string) => d.fs.files.has(path);
const placeholder = (path: string) => phone.engine.placeholderOf(path);
/** A file's entry on a test disk, to set its modified time as a real disk would have it. */
const mtimeOf = (d: TestDevice, path: string) => d.fs.files.get(path)!;
const conflicts = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.includes('(conflict'));

describe('placeholders moved outside Obsidian', () => {
	test('two empty image placeholders moved into a folder keep their images', async () => {
		laptop.fs.put('Lib/Pics/a.png', 'PNG image a');
		laptop.fs.put('Lib/Pics/b.png', 'PNG image b');
		await world.settle();
		expect(phone.fs.text('Lib/Pics/a.png')).toBe('');
		expect(phone.fs.text('Lib/Pics/b.png')).toBe('');
		// A file manager, with Obsidian closed: no rename event reaches the engine.
		await phone.fs.rename('Lib/Pics/a.png', 'Lib/Pics/Moved/a.png');
		await phone.fs.rename('Lib/Pics/b.png', 'Lib/Pics/Moved/b.png');
		await world.settle();
		expect(laptop.fs.text('Lib/Pics/Moved/a.png')).toBe('PNG image a');
		expect(laptop.fs.text('Lib/Pics/Moved/b.png')).toBe('PNG image b');
		expect(has(laptop, 'Lib/Pics/a.png')).toBe(false);
		expect(placeholder('Lib/Pics/Moved/a.png')).not.toBeNull();
	});

	test('two notes without frontmatter moved and renamed at once each keep their own body', async () => {
		laptop.fs.put('Lib/v.md', 'body of v\n');
		laptop.fs.put('Lib/w.md', 'body of w\n');
		await world.settle();
		// Written at different moments, as on a real disk: the modified times tell them apart.
		mtimeOf(phone, 'Lib/w.md').mtime = mtimeOf(phone, 'Lib/v.md').mtime + 5000;
		await world.settle();
		await phone.fs.rename('Lib/v.md', 'Lib/Sub/v renamed.md');
		await phone.fs.rename('Lib/w.md', 'Lib/Sub/w renamed.md');
		await world.settle();
		expect(laptop.fs.text('Lib/Sub/v renamed.md')).toBe('body of v\n');
		expect(laptop.fs.text('Lib/Sub/w renamed.md')).toBe('body of w\n');
		expect(has(laptop, 'Lib/v.md')).toBe(false);
	});

	test('identical placeholders moved and renamed at once, same moment: the move is undone, never a delete', async () => {
		laptop.fs.put('Lib/x.md', 'body of x\n');
		laptop.fs.put('Lib/y.md', 'body of y\n');
		await world.settle();
		expect(phone.fs.text('Lib/x.md')).toBe('');
		// Same size, content and modified time: nothing tells which went where.
		mtimeOf(phone, 'Lib/y.md').mtime = mtimeOf(phone, 'Lib/x.md').mtime;
		await world.settle();
		await phone.fs.rename('Lib/x.md', 'Lib/Sub/x renamed.md');
		await phone.fs.rename('Lib/y.md', 'Lib/Sub/y renamed.md');
		await world.settle();
		// Which went where can't be told from empty files: they go back where they were.
		expect(placeholder('Lib/x.md')).not.toBeNull();
		expect(placeholder('Lib/y.md')).not.toBeNull();
		expect(has(phone, 'Lib/Sub/x renamed.md')).toBe(false);
		expect(laptop.fs.text('Lib/x.md')).toBe('body of x\n');
		expect(laptop.fs.text('Lib/y.md')).toBe('body of y\n');
		expect(has(laptop, 'Lib/Sub/x renamed.md')).toBe(false);
		expect(phone.engine.progress.state).not.toBe('paused');
	});

	test('a move reported as a delete and a create (no rename event) keeps the note', async () => {
		laptop.fs.put('Lib/z.md', '---\na: 1\n---\nbody of z\n');
		await world.settle();
		expect(phone.fs.text('Lib/z.md')).toBe('---\na: 1\n---\n');
		await phone.fs.rename('Lib/z.md', 'Lib/Moved/z.md');
		phone.engine.fileDeleted('Lib/z.md');
		phone.engine.fileChanged('Lib/Moved/z.md');
		await world.settle();
		expect(laptop.fs.text('Lib/Moved/z.md')).toBe('---\na: 1\n---\nbody of z\n');
		expect(has(laptop, 'Lib/z.md')).toBe(false);
	});

	test('a new empty note next to empty placeholders still syncs', async () => {
		phone.fs.put('Lib/Untitled.md', '');
		phone.engine.fileChanged('Lib/Untitled.md');
		await world.settle();
		expect(laptop.fs.text('Lib/Untitled.md')).toBe('');
		expect(laptop.fs.text('Lib/x.md')).toBe('body of x\n');
	});

	test('deleting an empty placeholder and making a new empty note: a delete and a new note, never merged', async () => {
		laptop.fs.put('Lib/old.md', 'body of old\n');
		await world.settle();
		expect(phone.fs.text('Lib/old.md')).toBe('');
		phone.fs.files.delete('Lib/old.md');
		phone.engine.fileDeleted('Lib/old.md');
		phone.fs.put('Lib/Meeting.md', '');
		phone.engine.fileChanged('Lib/Meeting.md');
		phone.fs.put('Lib/Meeting.md', 'my meeting notes\n');
		phone.engine.fileChanged('Lib/Meeting.md');
		await world.settle();
		expect(laptop.fs.text('Lib/Meeting.md')).toBe('my meeting notes\n');
		expect(has(laptop, 'Lib/old.md')).toBe(false);
		expect(phone.fs.text('Lib/Meeting.md')).toBe('my meeting notes\n');
	});

	test('a note from a template next to a deleted placeholder with the same frontmatter is its own note', async () => {
		laptop.fs.put('Lib/Daily 1.md', '---\ntype: daily\n---\nday one\n');
		await world.settle();
		expect(phone.fs.text('Lib/Daily 1.md')).toBe('---\ntype: daily\n---\n');
		phone.fs.files.delete('Lib/Daily 1.md');
		phone.engine.fileDeleted('Lib/Daily 1.md');
		phone.fs.put('Lib/Daily 2.md', '---\ntype: daily\n---\n');
		phone.engine.fileChanged('Lib/Daily 2.md');
		await world.settle();
		expect(laptop.fs.text('Lib/Daily 2.md')).toBe('---\ntype: daily\n---\n');
		expect(has(laptop, 'Lib/Daily 1.md')).toBe(false);
	});

	test('a note placeholder renamed to .txt outside Obsidian carries its real text', async () => {
		laptop.fs.put('Lib/t.md', '---\nk: t\n---\nbody of t\n');
		await world.settle();
		await phone.fs.rename('Lib/t.md', 'Lib/t.txt');
		await world.settle();
		expect(laptop.fs.text('Lib/t.txt')).toBe('---\nk: t\n---\nbody of t\n');
		expect(has(laptop, 'Lib/t.md')).toBe(false);
	});

	test('renamed to .txt in Obsidian while offline: nothing is sent until it can carry its real text', async () => {
		laptop.fs.put('Lib/o.md', '---\nk: o\n---\nbody of o\n');
		await world.settle();
		// Offline: the server can't be reached for the download or a commit.
		const api = phone.engine.api as unknown as Record<'file' | 'commit', (...a: unknown[]) => Promise<unknown>>;
		const real = { file: api.file, commit: api.commit };
		api.file = api.commit = async () => {
			throw new TypeError('fetch failed');
		};
		try {
			await phone.fs.rename('Lib/o.md', 'Lib/o.txt');
			phone.engine.fileRenamed('Lib/o.md', 'Lib/o.txt');
			await phone.engine.syncNow().catch(() => {});
			expect(laptop.fs.text('Lib/o.md')).toBe('---\nk: o\n---\nbody of o\n');
		} finally {
			Object.assign(api, real);
		}
		await world.settle();
		expect(laptop.fs.text('Lib/o.txt')).toBe('---\nk: o\n---\nbody of o\n');
		expect(has(laptop, 'Lib/o.md')).toBe(false);
	});

	test('a placeholder deleted on its own is still a real delete', async () => {
		laptop.fs.put('Lib/gone.md', 'to be deleted\n');
		await world.settle();
		phone.fs.files.delete('Lib/gone.md');
		phone.engine.fileDeleted('Lib/gone.md');
		await world.settle();
		expect(has(laptop, 'Lib/gone.md')).toBe(false);
	});
});

describe('renames through Obsidian', () => {
	test('a rename event moves the file on the server with its content', async () => {
		laptop.fs.put('Lib/r.md', '---\nk: v\n---\nbody of r\n');
		await world.settle();
		await phone.fs.rename('Lib/r.md', 'Lib/r2.md');
		phone.engine.fileRenamed('Lib/r.md', 'Lib/r2.md');
		await world.settle();
		expect(laptop.fs.text('Lib/r2.md')).toBe('---\nk: v\n---\nbody of r\n');
		expect(placeholder('Lib/r2.md')).not.toBeNull();
	});

	test('a note placeholder renamed to .txt carries its real text, not the placeholder', async () => {
		laptop.fs.put('Lib/e.md', '---\nk: e\n---\nbody of e\n');
		await world.settle();
		await phone.fs.rename('Lib/e.md', 'Lib/e.txt');
		phone.engine.fileRenamed('Lib/e.md', 'Lib/e.txt');
		await world.settle();
		expect(laptop.fs.text('Lib/e.txt')).toBe('---\nk: e\n---\nbody of e\n');
		expect(has(laptop, 'Lib/e.md')).toBe(false);
	});

	test('a folder renamed moves its placeholders and keeps them current', async () => {
		laptop.fs.put('Lib/Folder/f.md', '---\nk: 1\n---\nbody of f\n');
		await world.settle();
		await phone.fs.rename('Lib/Folder/f.md', 'Lib/Folder2/f.md');
		await phone.engine.folderRenamed('Lib/Folder', 'Lib/Folder2');
		await world.settle();
		expect(laptop.fs.text('Lib/Folder2/f.md')).toBe('---\nk: 1\n---\nbody of f\n');
		laptop.fs.put('Lib/Folder2/f.md', '---\nk: 2\n---\nbody of f\n');
		await world.settle();
		expect(phone.fs.text('Lib/Folder2/f.md')).toBe('---\nk: 2\n---\n');
	});

	test('moved into a part kept whole, a placeholder downloads', async () => {
		laptop.fs.put('Lib/m.md', '---\nk: m\n---\nbody of m\n');
		await world.settle();
		expect(placeholder('Lib/m.md')).not.toBeNull();
		await laptop.fs.rename('Lib/m.md', 'Kept/m.md');
		laptop.engine.fileRenamed('Lib/m.md', 'Kept/m.md');
		await world.settle();
		expect(phone.fs.text('Kept/m.md')).toBe('---\nk: m\n---\nbody of m\n');
		expect(placeholder('Kept/m.md')).toBeNull();
	});
});

describe('downloading', () => {
	test('a line added below the frontmatter before downloading merges into the note', async () => {
		laptop.fs.put('Lib/Inbox.md', '---\ntype: inbox\n---\n- first\n');
		await world.settle();
		phone.fs.put('Lib/Inbox.md', '---\ntype: inbox\n---\n- captured on the phone\n');
		await world.settle();
		expect(laptop.fs.text('Lib/Inbox.md')).toBe('---\ntype: inbox\n---\n- first\n- captured on the phone\n');
		expect(conflicts(laptop)).toEqual([]);
	});

	test('a line added under a body without a final line break gets a line of its own', async () => {
		laptop.fs.put('Lib/Inbox2.md', '---\ntype: inbox\n---\n- first');
		await world.settle();
		phone.fs.put('Lib/Inbox2.md', '---\ntype: inbox\n---\n- captured\n');
		await world.settle();
		expect(laptop.fs.text('Lib/Inbox2.md')).toBe('---\ntype: inbox\n---\n- first\n- captured\n');
	});

	test('new notes arriving as placeholders fetch their frontmatter together, not one request each', async () => {
		const phoneApi = phone.engine.api as unknown as { noteHeads: (ids: string[]) => Promise<unknown> };
		const ask = phoneApi.noteHeads;
		let calls = 0;
		phoneApi.noteHeads = (ids) => {
			calls++;
			return ask(ids);
		};
		// The phone away while they're made, so it reads them as one page of changes (as a device joining does).
		await offline(phone);
		for (let i = 0; i < 30; i++) laptop.fs.put(`Lib/Batch/n${i}.md`, `---\nn: ${i}\n---\nbody ${i}\n`);
		await world.settle();
		try {
			await online(phone);
			await world.settle();
		} finally {
			phoneApi.noteHeads = ask;
		}
		expect(phone.fs.text('Lib/Batch/n17.md')).toBe('---\nn: 17\n---\n');
		expect(calls).toBeLessThanOrEqual(3);
	});

	test('an untouched placeholder is not read again on every pass', async () => {
		const fs = phone.fs as unknown as { readText: (p: string) => Promise<string> };
		const read = fs.readText.bind(phone.fs);
		let reads = 0;
		// Older than the moment it was looked at, as a file is a pass later (a record made within the same couple of
		// seconds as the file's own time is checked by content, on purpose).
		mtimeOf(phone, 'Lib/Batch/n3.md').mtime -= 60_000;
		await world.settle();
		fs.readText = (p) => {
			if (p === 'Lib/Batch/n3.md') reads++;
			return read(p);
		};
		try {
			await world.settle(3);
		} finally {
			fs.readText = read;
		}
		expect(reads).toBe(0);
	});

	test('a large note (in several segments) downloads without a conflict copy', async () => {
		const big = '---\nsize: big\n---\n' + Array.from({ length: 12000 }, (_, i) => `line ${i} of a long note, with some words in it\n`).join('');
		laptop.fs.put('Lib/Big.md', big);
		await world.settle();
		expect(phone.fs.text('Lib/Big.md')).toBe('---\nsize: big\n---\n');
		expect(await phone.engine.downloadNow('Lib/Big.md')).toBe(true);
		expect(phone.fs.text('Lib/Big.md')).toBe(big);
		await world.settle();
		expect(conflicts(phone)).toEqual([]);
		expect(conflicts(laptop)).toEqual([]);
	});
});

describe('clearing', () => {
	test('a note with an edit not sent yet is not cleared, and the edit arrives later', async () => {
		laptop.fs.put('Lib/Draft.md', 'original\n');
		await world.settle();
		expect(await phone.engine.downloadNow('Lib/Draft.md')).toBe(true);
		const api = phone.engine.api as unknown as { noteUpdate: (...a: unknown[]) => Promise<unknown> };
		const send = api.noteUpdate;
		api.noteUpdate = async () => {
			throw new Error('offline');
		};
		try {
			phone.fs.put('Lib/Draft.md', 'original\nedited on the phone\n');
			await phone.engine.syncNow();
			await phone.engine.evictIdle(0);
			expect(phone.fs.text('Lib/Draft.md')).toBe('original\nedited on the phone\n');
			expect(placeholder('Lib/Draft.md')).toBeNull();
		} finally {
			api.noteUpdate = send;
		}
		await world.settle();
		expect(laptop.fs.text('Lib/Draft.md')).toBe('original\nedited on the phone\n');
	});
});
