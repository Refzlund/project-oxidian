import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS, SyncError } from '@oxidian/protocol';
import { online, randomBytes, sentText, until, World, type TestDevice } from './harness';

// Waits here are bounded by `LIMITS.holdMs / 2` (a file still on the long hold never makes it), past bun's 5 s.
setDefaultTimeout(30_000);

/**
 * How long a new file is held from other people (`Files.holdNew`). Only a note made EMPTY is held while its owner
 * types (Obsidian makes a new note empty, and its name and first words, `Private: true` among them, come after):
 * for the owner's choice, 30 s by default, from their last edit, or until they close it. A note made with its text
 * (a paste, a template, a note Oxidian writes) and an attachment are held about a second: the note's `Private` is
 * read from that first upload, and an attachment waits first for its device's next mark, so the embed a note got as
 * it was pasted arrives before it.
 *
 * Timings are real (the local server's clock runs in real time, ticking every 250 ms); `world.server.advance` jumps
 * it where a test waits out a long hold.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => arthur.engine.connected && basia.engine.connected);
	await world.settle();
});
afterAll(() => world.stop());

/** Writes `path` on Arthur's laptop as Obsidian would, and returns when it was written (ms, real time). */
function arthurWrites(path: string, content: string | Uint8Array): number {
	arthur.fs.put(path, content);
	arthur.engine.fileChanged(path);
	return Date.now();
}

/**
 * The bound a "about a second" timing is checked against: well under the 30 s hold it replaced, so a loaded machine
 * can't fail it, while a file still on the old hold can never pass it (the server's clock runs in real time).
 * The measured times are printed; `LIMITS.newFileHoldMs` is the floor where a test checks one.
 */
const NOT_THE_LONG_HOLD = LIMITS.holdMs / 2;

/** How long after `since` Basia's laptop has `path` (fails past `ms`). */
async function reachesBasia(path: string, since: number, ms = NOT_THE_LONG_HOLD): Promise<number> {
	await until(() => basia.fs.files.has(path), ms);
	return Date.now() - since;
}

/** Lets both laptops sync with the server's clock held still: nothing held opens by time. */
async function syncStill(): Promise<void> {
	await world.settle(2, false);
}

const serverRow = (path: string) =>
	world.server.core(world.vault).files['sql'].all<{ hold_ms: number | null; wait_device: string | null }>('SELECT hold_ms, wait_device FROM files WHERE path = ? AND deleted = 0', path)[0];

test('a note made with its text reaches someone else in about a second', async () => {
	const at = arthurWrites('Fast/pasted.md', 'Pasted from elsewhere\n');
	const took = await reachesBasia('Fast/pasted.md', at);
	console.log(`a note made with its text reached Basia in ${took} ms`);
	expect(took).toBeGreaterThanOrEqual(LIMITS.newFileHoldMs - 50);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
	expect(basia.fs.text('Fast/pasted.md')).toBe('Pasted from elsewhere\n');
});

test('a private note made with its text (a template) is never shown', async () => {
	arthurWrites('Fast/template.md', '---\nPrivate: true\n---\nMy diary template\n');
	await Bun.sleep(2000);
	await world.settle(4);
	expect(basia.fs.files.has('Fast/template.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Fast/template.md');
	expect(sentText(world, basia)).not.toContain('My diary template');
});

test('a burst of 200 new files (notes and pictures) reaches someone else in a second or two', async () => {
	const at = Date.now();
	for (let i = 0; i < 200; i++) {
		if (i % 4 === 0) arthur.fs.put(`Burst/pic ${i}.png`, randomBytes(2_000, 100 + i));
		else arthur.fs.put(`Burst/note ${i}.md`, `note ${i}\n`);
		arthur.engine.fileChanged(i % 4 === 0 ? `Burst/pic ${i}.png` : `Burst/note ${i}.md`);
	}
	await until(() => [...basia.fs.files.keys()].filter((p) => p.startsWith('Burst/')).length === 200, NOT_THE_LONG_HOLD);
	const took = Date.now() - at;
	console.log(`200 new files reached Basia in ${took} ms`);
	// The bound that doesn't depend on the machine: every one of them on the short hold, none waiting for a mark.
	const rows = world.server.core(world.vault).files['sql'].all<{ hold_ms: number; wait_device: string | null }>("SELECT hold_ms, wait_device FROM files WHERE path LIKE 'Burst/%'");
	expect(rows).toHaveLength(200);
	expect(rows.every((r) => r.hold_ms === LIMITS.newFileHoldMs && r.wait_device === null)).toBe(true);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
});

test('a picture nobody embeds reaches someone else in about a second, after the mark that follows its commit', async () => {
	const at = arthurWrites('Fast/lone.png', randomBytes(20_000, 31));
	const took = await reachesBasia('Fast/lone.png', at);
	console.log(`a lone picture reached Basia in ${took} ms`);
	expect(took).toBeGreaterThanOrEqual(LIMITS.newFileHoldMs - 50);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
});

test("a PDF's first annotation, which makes its companion note, reaches someone else in about a second", async () => {
	arthur.fs.put('Papers/report.pdf', randomBytes(30_000, 41));
	await world.settle();
	expect(basia.fs.files.has('Papers/report.pdf')).toBe(true);
	// As the PDF view writes it (`writeCompanionFiles` → `writeCompanionNote`, its output here verbatim): the
	// companion note, made with its first annotation in one write.
	const text =
		'---\noxidian-pdf: "[[report.pdf]]"\n---\n```oxidian-pdf\n{"version":1,"pageMap":0,"remaps":[]}\n' +
		'{"id":"h1","type":"highlight","page":0,"created":"2026-12-19T10:00:00Z","color":"#ffd400","quads":[[10,10,110,10,10,22,110,22]],"quote":{"exact":"first highlight"}}\n' +
		'```\n\n<!-- oxidian-pdf-text -->\n\n<!-- /oxidian-pdf-text -->\n';
	const at = arthurWrites('Papers/report.md', text);
	const took = await reachesBasia('Papers/report.md', at);
	console.log(`a PDF's first annotation reached Basia in ${took} ms`);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
	expect(basia.fs.text('Papers/report.md')).toContain('first highlight');
});

test('a note made empty is held while it is typed, each edit starting the hold again', async () => {
	arthurWrites('Typed/Untitled.md', '');
	await syncStill();
	expect(serverRow('Typed/Untitled.md').hold_ms).toBe(LIMITS.holdMs);

	world.server.advance(20_000);
	arthurWrites('Typed/Untitled.md', 'The first words\n');
	await syncStill();
	world.server.advance(20_000);
	await syncStill();
	// 40 s since it was made, 20 s since the last edit.
	expect(basia.fs.files.has('Typed/Untitled.md')).toBe(false);

	world.server.advance(11_000);
	await syncStill();
	expect(basia.fs.text('Typed/Untitled.md')).toBe('The first words\n');
});

test('a note made empty and typed into before this device read it is still held while it is typed', async () => {
	// Obsidian makes the note empty (its create event says 0 bytes); the name and first words are typed before the
	// engine reads it, so its first upload already holds text.
	arthur.fs.put('Typed/Untitled 2.md', '');
	arthur.engine.fileCreated('Typed/Untitled 2.md', 0);
	arthur.fs.put('Typed/Untitled 2.md', 'Dear diary, today');
	arthur.engine.fileChanged('Typed/Untitled 2.md');
	// The name typed too: the note renamed, still before it went up.
	await arthur.fs.rename('Typed/Untitled 2.md', 'Typed/Meeting notes.md');
	arthur.engine.fileRenamed('Typed/Untitled 2.md', 'Typed/Meeting notes.md');
	await until(() => !!serverRow('Typed/Meeting notes.md'), 5000);
	expect(serverRow('Typed/Meeting notes.md').hold_ms).toBe(LIMITS.holdMs);

	// Well past the one-second hold: still held while it's typed.
	await Bun.sleep(2000);
	await syncStill();
	expect(basia.fs.files.has('Typed/Meeting notes.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Dear diary');
	world.server.advance(LIMITS.holdMs + 1_000);
	await syncStill();
	expect(basia.fs.text('Typed/Meeting notes.md')).toBe('Dear diary, today');
});

test('a note Oxidian makes with its text (its create event says so) takes the short hold', async () => {
	arthur.fs.put('Typed/Drawing.md', '---\noxidian-drawing: 1\n---\n');
	const at = Date.now();
	arthur.engine.fileCreated('Typed/Drawing.md', 30);
	const took = await reachesBasia('Typed/Drawing.md', at);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
});

test('`Private: true` typed into a note made empty, during its hold, is never shown', async () => {
	arthurWrites('Typed/Secret.md', '');
	await syncStill();
	world.server.advance(10_000);
	arthurWrites('Typed/Secret.md', '---\nPrivate: true\n---\nWhat nobody may read\n');
	await syncStill();
	await world.settle(6);
	expect(basia.fs.files.has('Typed/Secret.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Typed/Secret.md');
	expect(sentText(world, basia)).not.toContain('What nobody may read');
});

test('a note made empty and filled from a private template a moment later is never shown', async () => {
	arthurWrites('Typed/From template.md', '');
	await Bun.sleep(150);
	arthurWrites('Typed/From template.md', '---\nPrivate: true\n---\nTemplate body\n');
	await Bun.sleep(2000);
	await world.settle(6);
	expect(basia.fs.files.has('Typed/From template.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Template body');
});

test('closing a new note ends its hold: it reaches someone else in about a second', async () => {
	arthurWrites('Typed/Closed.md', '');
	await syncStill();
	const live = (await arthur.engine.openNote('Typed/Closed.md'))!;
	expect(live).not.toBeNull();
	live.text.insert(0, 'Done typing\n');
	await Bun.sleep(300);
	await syncStill();
	expect(basia.fs.files.has('Typed/Closed.md')).toBe(false);

	const at = Date.now();
	// Its tab closed: the editor lets go of the note, and the person has left it (as the plugin says, see `noteLeft`).
	live.close();
	arthur.engine.noteLeft(live.fileId);
	const took = await reachesBasia('Typed/Closed.md', at);
	console.log(`a new note closed reached Basia in ${took} ms`);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);
	expect(basia.fs.text('Typed/Closed.md')).toBe('Done typing\n');
});

test('closing a private new note shares nothing', async () => {
	arthurWrites('Typed/Closed private.md', '');
	await syncStill();
	const live = (await arthur.engine.openNote('Typed/Closed private.md'))!;
	live.text.insert(0, '---\nPrivate: true\n---\nnot for Basia\n');
	await Bun.sleep(300);
	live.close();
	arthur.engine.noteLeft(live.fileId);
	await Bun.sleep(1500);
	await world.settle(4);
	expect(basia.fs.files.has('Typed/Closed private.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('not for Basia');
});

test('a picture pasted into a private note while its commit was on its way never reaches someone else', async () => {
	arthur.fs.put('Pasted/Diary.md', '---\nPrivate: true\n---\nToday\n');
	await world.settle();
	const live = (await arthur.engine.openNote('Pasted/Diary.md'))!;
	await Bun.sleep(300);

	// Arthur's socket, held: the embed typed during the picture's commit, and the mark after it, wait here.
	const conn = (arthur.engine as unknown as { conn: { send(d: string | Uint8Array): boolean } }).conn;
	const send = conn.send.bind(conn);
	const queued: (string | Uint8Array)[] = [];
	let slow = false;
	conn.send = (data) => {
		if (!slow) return send(data);
		queued.push(data);
		return true;
	};
	const api = arthur.engine.api;
	const commit = api.commit;
	api.commit = async (ops, marker) => {
		if (ops.some((op) => op.op === 'put' && op.path === 'Pasted/scan.png')) {
			// The commit's marker was taken already: the embed is newer than it.
			slow = true;
			live.text.insert(live.text.length, '![[scan.png]]\n');
		}
		return commit(ops, marker);
	};
	try {
		arthurWrites('Pasted/scan.png', randomBytes(20_000, 51));
		await until(() => !!serverRow('Pasted/scan.png'), 5000);
		// Well past the short hold, the embed and the mark still on their way.
		await Bun.sleep(300);
		world.server.advance(5_000);
		await world.settle(2, false);
		expect(basia.fs.files.has('Pasted/scan.png')).toBe(false);
		expect(serverRow('Pasted/scan.png').wait_device).not.toBeNull();
	} finally {
		api.commit = commit;
		slow = false;
		for (const d of queued.splice(0)) send(d);
	}
	await Bun.sleep(1500);
	await world.settle(4);
	expect(basia.fs.files.has('Pasted/scan.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Pasted/scan.png');
	live.close();
	await world.settle();
});

test('the hold of my new empty notes is my choice: 30 s, 5 s or none', async () => {
	expect(await arthur.engine.api.noteHold()).toBe(30_000);
	await expect(arthur.engine.api.setNoteHold(1_000 as never)).rejects.toBeInstanceOf(SyncError);

	await arthur.engine.api.setNoteHold(5_000);
	expect(await arthur.engine.api.noteHold()).toBe(5_000);
	// Basia's own choice is apart.
	expect(await basia.engine.api.noteHold()).toBe(30_000);
	arthurWrites('Choice/five.md', '');
	await syncStill();
	expect(serverRow('Choice/five.md').hold_ms).toBe(5_000);
	world.server.advance(4_000);
	await syncStill();
	expect(basia.fs.files.has('Choice/five.md')).toBe(false);
	world.server.advance(1_500);
	await syncStill();
	expect(basia.fs.files.has('Choice/five.md')).toBe(true);

	await arthur.engine.api.setNoteHold(0);
	const at = arthurWrites('Choice/none.md', '');
	const took = await reachesBasia('Choice/none.md', at);
	console.log(`an empty note with no hold reached Basia in ${took} ms`);
	expect(took).toBeLessThan(NOT_THE_LONG_HOLD);

	await arthur.engine.api.setNoteHold(30_000);
	arthurWrites('Choice/thirty.md', '');
	await syncStill();
	world.server.advance(25_000);
	await syncStill();
	expect(basia.fs.files.has('Choice/thirty.md')).toBe(false);
	world.server.advance(6_000);
	await syncStill();
	expect(basia.fs.files.has('Choice/thirty.md')).toBe(true);
});

describe('right after typing in a note and closing it, in the half minute in which its count went out already', () => {
	// → GOTCHA: with typing gathered as it is for a person. Sent at once, as in the other tests, the count goes out each time too.
	let own: World;
	let [his, hers] = [] as unknown as [TestDevice, TestDevice];
	beforeAll(async () => {
		own = new World();
		own.liveBatchMs = LIMITS.liveBatchMs;
		his = await own.setup('Arthur');
		await online(his);
		his.fs.put('Day.md', 'Morning.\n');
		his.fs.put('On.md', 'On and on.\n');
		await own.settle();
		hers = await own.join(await his.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
		await online(hers);
		await until(() => his.engine.connected && hers.engine.connected);
	});
	afterAll(() => own.stop());

	for (const [what, path, content] of [
		['a note', 'Fast/after.md', 'Made right after\n'],
		['a picture', 'Fast/after.png', randomBytes(2000, 7)]
	] as const)
		test(`${what} he makes reaches her in a second or two`, async () => {
			const type = async (words: string) => {
				const live = (await his.engine.openNote('Day.md'))!;
				live.text.insert(live.text.length, words);
				return live;
			};
			// The count of these goes out at once, and the next one half a minute later, unless something waits for it.
			const before = await type('Before. ');
			await Bun.sleep(LIMITS.liveBatchMs + 500);
			before.close();
			await Bun.sleep(1000);

			(await type('And then. ')).close();
			his.fs.put(path, content);
			his.engine.fileChanged(path);
			const since = Date.now();
			await until(() => hers.fs.files.has(path), NOT_THE_LONG_HOLD);
			console.log(`${what} made right after typing reached Basia in ${Date.now() - since} ms`);
			await until(() => hers.fs.text('Day.md')!.includes('And then. '));
		});

	test('a note he makes while he types on in a third one reaches her all the same', async () => {
		// Mutant killed: the count planned anew with every letter, so that it goes out only once he stops.
		const on = (await his.engine.openNote('On.md'))!;
		const type = async (words: string) => {
			const live = (await his.engine.openNote('Day.md'))!;
			live.text.insert(live.text.length, words);
			return live;
		};
		const before = await type('Once more. ');
		await Bun.sleep(LIMITS.liveBatchMs + 500);
		before.close();
		await Bun.sleep(1000);

		(await type('And on. ')).close();
		his.fs.put('Fast/typing.md', 'Made while typing\n');
		his.engine.fileChanged('Fast/typing.md');
		const typing = setInterval(() => on.text.insert(on.text.length, 'x'), 30);
		try {
			await until(() => hers.fs.files.has('Fast/typing.md'), NOT_THE_LONG_HOLD);
		} finally {
			clearInterval(typing);
			on.close();
		}
	});
});
