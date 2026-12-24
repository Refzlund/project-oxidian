import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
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
/**
 * Runs `act` with the phone unable to reach the server (its calls fail as the network does), then lets one pass try
 * and fail, then reconnects. The engine stays running, as the plugin does offline.
 */
async function offlineWhile(act: () => Promise<void>): Promise<void> {
	const api = phone.engine.api as unknown as Record<string, unknown>;
	const real = new Map<string, unknown>();
	for (const name of ['file', 'commit', 'snapshot', 'noteHeads', 'noteLayout', 'changes', 'noteState', 'noteUpdate']) {
		real.set(name, api[name]);
		api[name] = async () => {
			throw new SyncError('network');
		};
	}
	try {
		await act();
		await phone.engine.syncNow().catch(() => {});
	} finally {
		for (const [name, fn] of real) api[name] = fn;
	}
}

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
		// The engine sees it empty first, as when Obsidian makes a new note.
		await Bun.sleep(50);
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
		// Obsidian reported the new note, so it went up as one before the scan: the delete is a delete.
		expect(has(laptop, 'Lib/Daily 1.md')).toBe(false);
	});

	test('moved by a copy and a delete (a fresh modified time): the original comes back, its body kept', async () => {
		laptop.fs.put('Lib/q.md', '---\nk: q\n---\nbody of q\n');
		await world.settle();
		phone.fs.put('Lib/Moved/q.md', phone.fs.text('Lib/q.md')!);
		phone.fs.files.delete('Lib/q.md');
		await world.settle();
		expect(laptop.fs.text('Lib/q.md')).toBe('---\nk: q\n---\nbody of q\n');
		expect(placeholder('Lib/q.md')).not.toBeNull();
	});

	test('an image placeholder deleted into .trash is deleted, not moved back', async () => {
		laptop.fs.put('Lib/Pics/c.png', 'PNG image c');
		await world.settle();
		await phone.fs.rename('Lib/Pics/c.png', '.trash/c.png');
		await world.settle();
		expect(has(laptop, 'Lib/Pics/c.png')).toBe(false);
		expect(has(phone, 'Lib/Pics/c.png')).toBe(false);
	});

	test('moved in Obsidian offline, then written into: the body is kept and the line merges', async () => {
		laptop.fs.put('Lib/plan.md', '---\nk: p\n---\nbody of plan\n');
		await world.settle();
		await offlineWhile(async () => {
			// Meanwhile the laptop changes its properties: that reaches the phone before its own move goes up.
			laptop.fs.put('Lib/plan.md', '---\nk: p2\n---\nbody of plan\n');
			await laptop.engine.syncNow();
			await phone.fs.rename('Lib/plan.md', 'Lib/Work/plan.md');
			phone.engine.fileRenamed('Lib/plan.md', 'Lib/Work/plan.md');
			await phone.engine.syncNow().catch(() => {});
			phone.fs.put('Lib/Work/plan.md', '---\nk: p\n---\nadded on the phone\n');
			phone.engine.fileChanged('Lib/Work/plan.md');
			// Written a while before the phone is back online, as on a real trip (not within the seconds a fresh
			// write is still checked by content).
			mtimeOf(phone, 'Lib/Work/plan.md').mtime -= 5000;
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Work/plan.md')).toBe('---\nk: p2\n---\nbody of plan\nadded on the phone\n');
		expect(has(laptop, 'Lib/plan.md')).toBe(false);
	});

	test('archived in Obsidian offline and a fresh note started at the old path: two notes, nothing merged', async () => {
		laptop.fs.put('Lib/In3.md', '---\ntype: inbox\n---\n- old item\n');
		await world.settle();
		await offlineWhile(async () => {
			// Meanwhile the laptop adds to it: that change reaches the phone before its own move goes up.
			laptop.fs.put('Lib/In3.md', '---\ntype: inbox\n---\n- old item\n- from the laptop\n');
			await laptop.engine.syncNow();
			await phone.fs.rename('Lib/In3.md', 'Lib/Archive/In3 old.md');
			phone.engine.fileRenamed('Lib/In3.md', 'Lib/Archive/In3 old.md');
			phone.fs.put('Lib/In3.md', '---\ntype: inbox\n---\n- fresh item\n');
			phone.engine.fileChanged('Lib/In3.md');
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Archive/In3 old.md')).toBe('---\ntype: inbox\n---\n- old item\n- from the laptop\n');
		expect(placeholder('Lib/Archive/In3 old.md')).not.toBeNull();
		expect(laptop.fs.text('Lib/In3.md')).toBe('---\ntype: inbox\n---\n- fresh item\n');
	});

	test('a folder renamed in Obsidian offline, a placeholder in it rewritten by the link updater: body kept', async () => {
		laptop.fs.put('Lib/Proj/task.md', '---\nup: "[[Lib/Proj/index]]"\n---\nbody of task\n');
		await world.settle();
		await offlineWhile(async () => {
			await phone.fs.rename('Lib/Proj/task.md', 'Lib/Done/task.md');
			// Only the folder's event: the engine moves what's inside with it.
			phone.engine.folderRenamed('Lib/Proj', 'Lib/Done');
			await phone.engine.syncNow().catch(() => {});
			phone.fs.put('Lib/Done/task.md', '---\nup: "[[Lib/Done/index]]"\n---\n');
			phone.engine.fileChanged('Lib/Done/task.md');
			mtimeOf(phone, 'Lib/Done/task.md').mtime -= 5000;
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Done/task.md')).toBe('---\nup: "[[Lib/Done/index]]"\n---\nbody of task\n');
		expect(has(laptop, 'Lib/Proj/task.md')).toBe(false);
	});

	test('moved offline and opened right after reconnecting: the move still goes up, and stays', async () => {
		laptop.fs.put('Lib/Open.md', '---\nk: o1\n---\nbody of open\n');
		await world.settle();
		await offlineWhile(async () => {
			await phone.fs.rename('Lib/Open.md', 'Lib/Filed/Open.md');
			phone.engine.fileRenamed('Lib/Open.md', 'Lib/Filed/Open.md');
		});
		// Opened before the next pass sends the move.
		expect(await phone.engine.downloadNow('Lib/Filed/Open.md')).toBe(true);
		laptop.fs.put('Lib/Filed/Open.md', '---\nk: o2\n---\nbody of open\n');
		await world.settle();
		expect(laptop.fs.text('Lib/Filed/Open.md')).toBe('---\nk: o2\n---\nbody of open\n');
		expect(phone.fs.text('Lib/Filed/Open.md')).toBe('---\nk: o2\n---\nbody of open\n');
		expect(has(laptop, 'Lib/Open.md')).toBe(false);
		expect(has(phone, 'Lib/Open.md')).toBe(false);
		expect(conflicts(phone)).toEqual([]);
	});

	test('an unrelated empty file elsewhere never undoes deleting an image placeholder', async () => {
		laptop.fs.put('Lib/Pics/d.png', 'PNG image d');
		await world.settle();
		phone.fs.put('.oxidian/keep', '');
		phone.fs.put('Lib/Other/d.png', '');
		phone.fs.files.delete('Lib/Pics/d.png');
		await world.settle();
		expect(has(laptop, 'Lib/Pics/d.png')).toBe(false);
		expect(has(phone, 'Lib/Pics/d.png')).toBe(false);
	});

	test('a deleted placeholder is deleted even when a file with other name holds the same frontmatter', async () => {
		laptop.fs.put('Lib/Same A.md', '---\nk: same\n---\nbody of a\n');
		await world.settle();
		phone.fs.put('Lib/Same B.md', '---\nk: same\n---\n');
		phone.fs.files.delete('Lib/Same A.md');
		await world.settle();
		expect(has(laptop, 'Lib/Same A.md')).toBe(false);
		expect(laptop.fs.text('Lib/Same B.md')).toBe('---\nk: same\n---\n');
	});

	test('an image placeholder moved in Obsidian offline and then replaced: moved, and the new image goes up', async () => {
		laptop.fs.put('Lib/Pics/e.png', 'PNG image e');
		await world.settle();
		await offlineWhile(async () => {
			await phone.fs.rename('Lib/Pics/e.png', 'Lib/Pics/Kept/e.png');
			phone.engine.fileRenamed('Lib/Pics/e.png', 'Lib/Pics/Kept/e.png');
			phone.fs.put('Lib/Pics/Kept/e.png', 'PNG image e, redrawn');
			phone.engine.fileChanged('Lib/Pics/Kept/e.png');
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Pics/Kept/e.png')).toBe('PNG image e, redrawn');
		expect(has(laptop, 'Lib/Pics/e.png')).toBe(false);
	});

	test('two placeholders swapped offline through a third name: swapped everywhere, nothing corrupted', async () => {
		laptop.fs.put('Lib/Draft.md', '---\nk: draft\n---\nbody of draft\n');
		laptop.fs.put('Lib/Final.md', '---\nk: final\n---\nbody of final\n');
		await world.settle();
		await offlineWhile(async () => {
			for (const [a, b] of [['Lib/Draft.md', 'Lib/tmp.md'], ['Lib/Final.md', 'Lib/Draft.md'], ['Lib/tmp.md', 'Lib/Final.md']]) {
				await phone.fs.rename(a, b);
				phone.engine.fileRenamed(a, b);
			}
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Draft.md')).toBe('---\nk: final\n---\nbody of final\n');
		expect(laptop.fs.text('Lib/Final.md')).toBe('---\nk: draft\n---\nbody of draft\n');
		expect(phone.fs.text('Lib/Draft.md')).toBe('---\nk: final\n---\n');
		expect(has(laptop, 'Lib/tmp.md')).toBe(false);
		expect([...laptop.fs.files.keys()].filter((p) => p.includes('(moving)'))).toEqual([]);
		expect(conflicts(laptop)).toEqual([]);
		expect(conflicts(phone)).toEqual([]);
	});

	test("renamed offline onto the name of a note deleted offline: that note's delete still goes up", async () => {
		laptop.fs.put('Lib/Old name.md', '---\nk: old\n---\nbody of old\n');
		laptop.fs.put('Lib/Other.md', '---\nk: other\n---\nbody of other\n');
		await world.settle();
		await offlineWhile(async () => {
			phone.fs.files.delete('Lib/Old name.md');
			phone.engine.fileDeleted('Lib/Old name.md');
			await phone.fs.rename('Lib/Other.md', 'Lib/Old name.md');
			phone.engine.fileRenamed('Lib/Other.md', 'Lib/Old name.md');
		});
		await world.settle();
		expect(laptop.fs.text('Lib/Old name.md')).toBe('---\nk: other\n---\nbody of other\n');
		expect(has(laptop, 'Lib/Other.md')).toBe(false);
		expect(conflicts(laptop)).toEqual([]);
	});

	test('a file kept whole, renamed and edited while sync was busy: the edit goes up', async () => {
		laptop.fs.put('Kept/pic.png', 'PNG kept image');
		await world.settle();
		expect(phone.fs.text('Kept/pic.png')).toBe('PNG kept image');
		await phone.fs.rename('Kept/pic.png', 'Kept/pic2.png');
		phone.fs.put('Kept/pic2.png', 'PNG kept image, edited');
		mtimeOf(phone, 'Kept/pic2.png').mtime -= 5000;
		// The rename reaches the engine only now (its queue was busy).
		phone.engine.fileRenamed('Kept/pic.png', 'Kept/pic2.png');
		await world.settle();
		expect(laptop.fs.text('Kept/pic2.png')).toBe('PNG kept image, edited');
	});

	test('a download that keeps failing is tried once per pass, not on every rename Obsidian reports back', async () => {
		laptop.fs.put('Lib/loop.md', '---\nk: l\n---\nbody of loop\n');
		await world.settle();
		const fs = phone.fs as unknown as { rename: (a: string, b: string) => Promise<void> };
		const rename = fs.rename.bind(phone.fs);
		const api = phone.engine.api as unknown as Record<string, unknown>;
		const noteState = api.noteState;
		let renames = 0;
		fs.rename = async (a, b) => {
			renames++;
			await rename(a, b);
			phone.engine.fileRenamed(a, b);
		};
		// The note itself can't be read (online, but the download fails for another reason).
		api.noteState = async () => {
			throw new Error('broken note');
		};
		try {
			await rename('Lib/loop.md', 'Lib/loop.txt');
			phone.engine.fileRenamed('Lib/loop.md', 'Lib/loop.txt');
			await Bun.sleep(200);
			expect(renames).toBeLessThanOrEqual(4);
		} finally {
			fs.rename = rename;
			api.noteState = noteState;
		}
		await world.settle();
		expect(laptop.fs.text('Lib/loop.txt')).toBe('---\nk: l\n---\nbody of loop\n');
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
		// Obsidian reports every rename back, sync's own too: sync mustn't keep moving it while it can't download.
		const fs = phone.fs as unknown as { rename: (a: string, b: string) => Promise<void> };
		const rename = fs.rename.bind(phone.fs);
		let renames = 0;
		fs.rename = async (a, b) => {
			renames++;
			await rename(a, b);
			phone.engine.fileRenamed(a, b);
		};
		try {
			await offlineWhile(async () => {
				await rename('Lib/o.md', 'Lib/o.txt');
				phone.engine.fileRenamed('Lib/o.md', 'Lib/o.txt');
				await Bun.sleep(100);
			});
			expect(renames).toBeLessThanOrEqual(2);
		} finally {
			fs.rename = rename;
		}
		expect(laptop.fs.text('Lib/o.md')).toBe('---\nk: o\n---\nbody of o\n');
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

	test('a placeholder an older release cut elsewhere (at `...`) splices exactly when a line is added to it', async () => {
		const whole = '---\ntype: inbox\n...\nmore: yes\n---\n- first\n';
		laptop.fs.put('Lib/Old.md', whole);
		await world.settle();
		// Today's head runs to the line starting `---`, as Obsidian's frontmatter does.
		expect(phone.fs.text('Lib/Old.md')).toBe('---\ntype: inbox\n...\nmore: yes\n---\n');
		// As the previous release placed it: cut at its `...` line, which is the agreed text.
		const id = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Lib/Old.md')!.fileId;
		const old = '---\ntype: inbox\n...\n';
		await phone.store.set(`text:${id}`, old);
		phone.fs.put('Lib/Old.md', old + '- captured on the phone\n');
		await world.settle();
		expect(laptop.fs.text('Lib/Old.md')).toBe(whole + '- captured on the phone\n');
		expect(conflicts(laptop)).toEqual([]);
	});

	test('a property set on the empty placeholder of a note with no frontmatter goes above its body', async () => {
		laptop.fs.put('Lib/Plain.md', 'just text\n');
		await world.settle();
		expect(phone.fs.text('Lib/Plain.md')).toBe('');
		phone.fs.put('Lib/Plain.md', '---\nstatus: done\n---\n');
		await world.settle();
		expect(laptop.fs.text('Lib/Plain.md')).toBe('---\nstatus: done\n---\njust text\n');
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

	test('a download that fails while writing leaves a placeholder, which later changes elsewhere leave alone', async () => {
		laptop.fs.put('Lib/Fail.md', '---\nk: f\n---\nbody of fail\n');
		await world.settle();
		const fs = phone.fs as unknown as { writeText: (p: string, t: string) => Promise<void> };
		const write = fs.writeText.bind(phone.fs);
		fs.writeText = async (p, t) => {
			if (p === 'Lib/Fail.md') throw new Error('disk full');
			return write(p, t);
		};
		try {
			expect(await phone.engine.downloadNow('Lib/Fail.md')).toBe(false);
		} finally {
			fs.writeText = write;
		}
		laptop.fs.put('Lib/Fail.md', '---\nk: f\n---\nbody of fail, edited\n');
		await world.settle();
		expect(placeholder('Lib/Fail.md')).not.toBeNull();
		expect(phone.fs.text('Lib/Fail.md')).toBe('---\nk: f\n---\n');
	});

	test('a merge into a written placeholder that fails half-way never doubles the body when it is tried again', async () => {
		laptop.fs.put('Lib/Once.md', '---\nk: once\n---\nbody of once\n');
		await world.settle();
		const store = phone.store as unknown as { set: (k: string, v: unknown) => Promise<void> };
		const set = store.set.bind(phone.store);
		let failed = false;
		// Right after the body was put back on disk, saving the agreed text fails once (the app quit, say).
		store.set = async (k, v) => {
			if (!failed && k.startsWith('text:') && typeof v === 'string' && v.includes('body of once')) {
				failed = true;
				throw new Error('quit');
			}
			return set(k, v);
		};
		try {
			phone.fs.put('Lib/Once.md', '---\nk: once\n---\n- captured\n');
			await world.settle();
		} finally {
			store.set = set;
		}
		expect(failed).toBe(true);
		await world.settle();
		expect(laptop.fs.text('Lib/Once.md')).toBe('---\nk: once\n---\nbody of once\n- captured\n');
		expect(phone.fs.text('Lib/Once.md')).toBe('---\nk: once\n---\nbody of once\n- captured\n');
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

/**
 * What a writer asks before writing a file on disk without waiting behind the whole queue (comments): the record
 * (`placeholderOf`), and whether queued work may still change it (`placeholderMayChange`).
 */
describe('whether a placeholder record may still change', () => {
	test('a move queued to a path (file or folder) says so until it has run, and only for that path', async () => {
		laptop.fs.put('Lib/Ask/a.md', '---\nk: a\n---\nbody of a\n');
		laptop.fs.put('Lib/Ask/b.md', '---\nk: b\n---\nbody of b\n');
		await world.settle();
		expect(placeholder('Lib/Ask/a.md')).not.toBeNull();
		expect(phone.engine.placeholderMayChange('Lib/Ask/a.md')).toBe(false);

		await phone.fs.rename('Lib/Ask/a.md', 'Lib/Ask/a moved.md');
		phone.engine.fileRenamed('Lib/Ask/a.md', 'Lib/Ask/a moved.md');
		await phone.fs.rename('Lib/Ask/a moved.md', 'Lib/Asked/a moved.md');
		await phone.fs.rename('Lib/Ask/b.md', 'Lib/Asked/b.md');
		phone.engine.folderRenamed('Lib/Ask', 'Lib/Asked');
		// Asked before the queue has got to either: the record doesn't know the new paths yet.
		expect(placeholder('Lib/Ask/a moved.md')).toBeNull();
		expect(phone.engine.placeholderMayChange('Lib/Ask/a moved.md')).toBe(true);
		expect(phone.engine.placeholderMayChange('Lib/Asked/b.md')).toBe(true);
		expect(phone.engine.placeholderMayChange('Lib/Other.md')).toBe(false);
		expect(phone.engine.placeholderMayChange('Lib/Asked other.md')).toBe(false);

		await world.settle();
		expect(placeholder('Lib/Asked/a moved.md')).not.toBeNull();
		expect(phone.engine.placeholderMayChange('Lib/Ask/a moved.md')).toBe(false);
		expect(phone.engine.placeholderMayChange('Lib/Asked/b.md')).toBe(false);
	});

	test('a pass clearing unused files says so for every path while it is queued', async () => {
		const clearing = phone.engine.evictIdle(60 * 60 * 1000);
		expect(phone.engine.placeholderMayChange('Lib/Anything.md')).toBe(true);
		await clearing;
		expect(phone.engine.placeholderMayChange('Lib/Anything.md')).toBe(false);
	});
});
