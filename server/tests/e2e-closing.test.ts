import { afterEach, describe, expect, test } from 'bun:test';
import type { LiveNote } from '@oxidian/sync-client';
import { until, type TestDevice, type World } from './harness';
import { copies, sharing as share, told, type WatchedNet } from './saved-meanwhile';

/**
 * A note saved by another program or plugin just before its tab closes, or after it, with sync not at it yet. As the tab
 * closes, the note's document is written over the file: over the editor's own last save, never over anyone else's.
 */

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const NOTE = 'Note.md';
const note = (rent: string, food = '7', end = '') => `# Budget\n\nRent is ${rent}.\n\nA line between.\n\nFood is ${food}.\n${end}`;
/** What a device's note and its copies hold. */
const texts = (d: TestDevice) => [NOTE, ...copies(d)].map((p) => d.fs.text(p));

/** Basia has the note open in an editor, as Arthur has it too. */
async function opened(): Promise<LiveNote> {
	({ world, arthur, basia, net } = await share(NOTE, note('100')));
	const live = (await basia.engine.openNote(NOTE))!;
	// (As every view does once it shows the note.)
	live.onClosed(() => {});
	return live;
}
/** What the plugin says of an editor nothing was saved from since it was bound: the text it had loaded. */
const loaded = () => note('100');
/** She types at the end of the note. */
const type = (live: LiveNote, text: string) => live.text.insert(live.text.length, text);
/** Runs `then` as a picture is on its way down to Basia, which keeps her sync busy until it's through. */
async function whileBusy(then: () => Promise<void> | void): Promise<void> {
	let done = false;
	net.watch(async () => {
		if (done) return;
		done = true;
		await then();
	});
	arthur.fs.put('Photo.png', crypto.getRandomValues(new Uint8Array(900_000)));
	await world.settle();
	expect(done).toBe(true);
}

describe('another program saves the note', () => {
	test('right after its tab closed: the save stays, on both devices', async () => {
		const live = await opened();
		live.close(loaded);
		basia.fs.put(NOTE, note('100', '25'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100', '25')]);
	});

	for (const wait of [5, 400])
		test(`${wait} ms after its tab closed, with sync busy: the save stays, and what she typed too`, async () => {
			const live = await opened();
			type(live, 'A cat.\n');
			let saved = loaded();
			await whileBusy(async () => {
				live.close(() => saved);
				// Obsidian's own last save, then the program's.
				saved = note('100', '7', 'A cat.\n');
				basia.fs.put(NOTE, saved);
				await Bun.sleep(wait);
				basia.fs.put(NOTE, note('100', '25', 'A cat.\n'));
				await Bun.sleep(20);
			});
			for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100', '25', 'A cat.\n')]);
		});

	test("just before its tab closed, with his change in the note and not in the file: both stay", async () => {
		const live = await opened();
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		basia.fs.put(NOTE, note('100', '25'));
		live.close(loaded);
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25')]);
	});

	test('from an older save of the editor, which had saved once more since: what she typed last stays', async () => {
		const live = await opened();
		type(live, 'One.\n');
		const saved = live.text.toString();
		type(live, 'Two.\n');
		// (It read the file before her last words were in it.)
		basia.fs.put(NOTE, saved.replace('Food is 7', 'Food is 25'));
		live.close(() => saved);
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100', '25', 'One.\nTwo.\n')]);
	});

	test("on the line she typed on, and nobody says what her editor saved: a conflict copy keeps the program's", async () => {
		const live = await opened();
		live.text.insert(live.text.toString().indexOf('.', 12), ' a month');
		basia.fs.put(NOTE, note('250'));
		live.close();
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100 a month'), note('250')]);
	});

	// The file is the document with one stretch left out then, as an older save of her own would be.
	describe('and takes out the line she had just typed on: a conflict copy keeps that', () => {
		const typed = note('100 a month');
		const without = typed.replace('Rent is 100 a month.\n\n', '');
		async function typesOn(): Promise<LiveNote> {
			const live = await opened();
			live.text.insert(live.text.toString().indexOf('.', 12), ' a month');
			expect(live.text.toString()).toBe(typed);
			return live;
		}

		test("as a view closes that knows its own texts, and this isn't one", async () => {
			const live = await typesOn();
			basia.fs.put(NOTE, without);
			live.close(undefined, () => false);
			await world.settle();
			for (const d of [arthur, basia]) expect(texts(d)).toEqual([typed, without]);
			expect(told(basia)).toHaveLength(1);
		});

		test('at its second save, as sync is about to write the first together with hers', async () => {
			const live = await typesOn();
			const first = note('100', '25');
			const second = first.replace('Rent is 100.\n\n', '');
			basia.fs.put(NOTE, first);
			const replace = basia.fs.replaceText.bind(basia.fs);
			basia.fs.replaceText = async (path, expected, text) => {
				if (path === NOTE && expected === first) basia.fs.put(NOTE, second);
				return replace(path, expected, text);
			};
			live.close(loaded);
			await world.settle();
			for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100 a month', '25'), second]);
			expect(told(basia)).toHaveLength(1);
		});
	});

	test('right after its tab closed, and she opens the note again before sync got to it: the save is in what she sees', async () => {
		const live = await opened();
		type(live, 'A cat.\n');
		let shown = '';
		await whileBusy(async () => {
			live.close(() => note('100', '7', 'A cat.\n'));
			basia.fs.put(NOTE, note('100', '25', 'A cat.\n'));
			const next = (await basia.engine.openNote(NOTE))!;
			shown = next.text.toString();
			next.close();
		});
		expect(shown).toBe(note('100', '25', 'A cat.\n'));
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([shown]);
	});

	test('in the very moment the closing write replaces the file: merged too', async () => {
		const live = await opened();
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		const replace = basia.fs.replaceText.bind(basia.fs);
		let saved = false;
		basia.fs.replaceText = async (path, ...rest) => {
			if (path === NOTE && !saved) {
				saved = true;
				basia.fs.put(NOTE, note('100', '25'));
			}
			return replace(path, ...rest);
		};
		live.close(loaded);
		await world.settle();
		expect(saved).toBe(true);
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25')]);
	});

	test('on the very line she typed in: hers is the note, the other is kept as a copy, and she is told', async () => {
		const live = await opened();
		live.text.insert(live.text.toString().indexOf('100') + 3, ' or more');
		live.close(loaded);
		basia.fs.put(NOTE, note('55'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100 or more'), note('55')]);
		expect(told(basia)).toHaveLength(1);
	});
});

// Guards: true before too, when the document was written over whatever the file held.
describe("the editor's own saves are not another program's", () => {
	test('an older one still on the disk is written over, with no copy', async () => {
		const live = await opened();
		live.text.insert(live.text.toString().indexOf('100') + 3, ' or');
		const saved = live.text.toString();
		basia.fs.put(NOTE, saved);
		live.text.insert(live.text.toString().indexOf(' or') + 3, ' more');
		live.close(() => saved);
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100 or more')]);
		expect(told(basia)).toEqual([]);
	});

	test('its last one, landing after the close, and his change since: his stays', async () => {
		const live = await opened();
		live.text.insert(live.text.toString().indexOf('100') + 3, ' or more');
		const last = live.text.toString();
		await whileBusy(async () => {
			live.close(loaded);
			basia.fs.put(NOTE, last);
			arthur.fs.put(NOTE, arthur.fs.text(NOTE)!.replace('Food is 7', 'Food is 30'));
			await arthur.engine.syncNow();
		});
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('100 or more', '30')]);
	});

	test('one nobody told of, older than his change in the note: his is not taken out again', async () => {
		const live = await opened();
		type(live, 'A cat.\n');
		const last = live.text.toString();
		arthur.fs.put(NOTE, note('40'));
		await arthur.engine.syncNow();
		await world.settle(1);
		expect(live.text.toString()).toContain('Rent is 40');
		// Obsidian wrote what the editor held a moment before his change came in, and hasn't said so yet.
		basia.fs.put(NOTE, last);
		live.close(() => note('100'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '7', 'A cat.\n')]);
	});

	test('a note only looked at is not written', async () => {
		const live = await opened();
		const before = basia.fs.files.get(NOTE)!.mtime;
		live.close(() => note('100'));
		await world.settle();
		expect(basia.fs.files.get(NOTE)!.mtime).toBe(before);
	});
});

test('a note deleted right after its tab closed stays deleted', async () => {
	const live = await opened();
	type(live, 'A cat.\n');
	live.close();
	basia.fs.files.delete(NOTE);
	await world.settle();
	for (const d of [arthur, basia]) expect(d.fs.files.has(NOTE)).toBe(false);
});

describe('a note he renames, and she deletes it before her device has that: it is at his name on both, as his is the later wish', () => {
	const HIS = 'His.md';
	async function hisRename(): Promise<void> {
		await arthur.fs.rename(NOTE, HIS);
		arthur.engine.fileRenamed(NOTE, HIS);
		await arthur.engine.idle();
	}

	for (const open of [true, false])
		for (const first of ['her deletion', 'his rename'] as const)
			test(`${open ? 'with its tab open, which closes' : 'with no tab on it'}, ${first} being on its way first`, async () => {
				const live = await opened();
				if (!open) {
					live.close(loaded);
					await world.settle();
				}
				let deleted = false;
				let renamed = false;
				const deletes = () => {
					deleted = true;
					basia.fs.files.delete(NOTE);
					basia.engine.fileDeleted(NOTE);
					if (open) live.close(loaded);
				};
				if (first === 'her deletion') {
					net.onCommit = async (body) => {
						if (!renamed && body.includes('"delete"')) await hisRename();
						renamed = true;
					};
					deletes();
				} else {
					net.onAnswer = (url) => void (!deleted && url.includes('/changes') && deletes());
					await hisRename();
					renamed = true;
				}
				await until(() => deleted && renamed);
				await world.settle(5);
				for (const d of [arthur, basia]) expect([d.fs.text(NOTE), d.fs.text(HIS)]).toEqual([undefined, note('100')]);
			});
});

for (const open of [true, false])
	test(`a note she deletes as her device reads the server's log, ${open ? 'with its tab open, which closes' : 'with no tab on it'}, and nobody renames: it stays deleted, on both`, async () => {
		const live = await opened();
		// (With nothing else in the vault, its only file gone would read as the folder being emptied.)
		for (let i = 0; i < 4; i++) arthur.fs.put(`Other ${i}.md`, 'Other.\n');
		if (!open) live.close(loaded);
		await world.settle();
		let deleted = false;
		net.onAnswer = (url) => {
			if (deleted || !url.includes('/changes')) return;
			deleted = true;
			basia.fs.files.delete(NOTE);
			basia.engine.fileDeleted(NOTE);
			if (open) live.close(loaded);
		};
		await world.settle(6);
		expect(deleted).toBe(true);
		for (const d of [arthur, basia]) expect(d.fs.text(NOTE)).toBeUndefined();
	});
