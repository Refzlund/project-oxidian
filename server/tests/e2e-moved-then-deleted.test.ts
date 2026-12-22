import { afterEach, describe, expect, test } from 'bun:test';
import { offline, online, until, type TestDevice, type World } from './harness';
import { canvas, sharing as share, type WatchedNet } from './saved-meanwhile';

/**
 * A file moved and deleted a moment later, while sync is still busy with the move. A device reads its own move back from the
 * server's log and fetches the note's text again; a note deleted during that fetch was taken for one still to be written, so
 * its own device put it back, the deletion was never sent, and it stayed on every device, with nobody told.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const TEXT = 'A line.\n';
const KINDS = { note: ['md', TEXT], canvas: ['canvas', canvas({ a: 'one' })], picture: ['png', 'not really a picture'] } as const;

/** Both have the file at `path`, and another beside it. */
async function sharing(path: string, content: string): Promise<void> {
	({ world, arthur, basia, net } = await share('Other.md', 'Other.\n'));
	arthur.fs.put(path, content);
	await world.settle();
	expect(basia.fs.text(path)).toBe(content);
}

/** What a device has besides `Other.md`, path → text. */
const has = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => !p.startsWith('.') && p !== 'Other.md').map((p) => [p, d.fs.text(p)!]));

/** Basia moves a file, or (`folder`) the folder it's in, as Obsidian tells of it. */
async function move(from: string, to: string, folder = false): Promise<void> {
	await basia.fs.rename(from, to);
	if (folder) basia.engine.folderRenamed(from.split('/')[0], to.split('/')[0]);
	basia.engine.fileRenamed(from, to);
}
function remove(path: string): void {
	basia.fs.files.delete(path);
	basia.engine.fileDeleted(path);
}

/** Runs `act` the first time the server has answered a request of Basia's for `what` from now on. Returns whether it ran. */
function asAnswered(what: string, act: () => Promise<void> | void): () => boolean {
	let ran = false;
	net.onAnswer = async (url) => {
		if (ran || !url.includes(what)) return;
		ran = true;
		await act();
	};
	return () => ran;
}

/** What the device asks the server for after a move, in order: the move itself, its log, and the file's text or list of chunks. */
const STEPS = { note: ['/commit', '/changes', '/notes/'], canvas: ['/commit', '/files/', '/changes'], picture: ['/commit', '/files/', '/changes'] } as const;

for (const folder of [false, true])
	for (const kind of ['note', 'canvas', 'picture'] as const)
		for (const step of STEPS[kind])
			// Only the note, as its text is fetched, came back before; the others are guards.
			test(`a ${kind} ${folder ? 'whose folder is ' : ''}moved, and deleted as ${step} is answered: it stays deleted, on both devices`, async () => {
				const [ext, content] = KINDS[kind];
				await sharing(`Old/plan.${ext}`, content);
				const to = folder ? `New/plan.${ext}` : `Old/moved.${ext}`;
				const deleted = asAnswered(step, () => remove(to));
				await move(`Old/plan.${ext}`, to, folder);
				await until(deleted);
				await world.settle(3);
				for (const d of [arthur, basia]) expect(has(d)).toEqual({});
			});

describe('a note moved, and deleted as its text is fetched again', () => {
	const [FROM, TO] = ['Plan.md', 'Moved.md'];
	/** Moves the note, and runs `act` as its text comes. */
	async function asItComes(act: () => void): Promise<void> {
		const ran = asAnswered('/notes/', act);
		await move(FROM, TO);
		await until(ran);
	}

	test('with words of her own from a moment before: it stays deleted', async () => {
		await sharing(FROM, TEXT);
		const open = (await basia.engine.openNote(FROM))!;
		open.segments()[0].insert(0, 'Her words.\n');
		basia.fs.put(FROM, open.segments()[0].toString());
		open.close();
		await asItComes(() => remove(TO));
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({});
	});

	test('and her connection drops at that moment: it is deleted once she is back', async () => {
		await sharing(FROM, TEXT);
		await asItComes(() => {
			remove(TO);
			basia.online = false;
		});
		await offline(basia);
		await online(basia);
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({});
	});

	// A guard: true before too.
	test('and made anew under the same name at once: the new note stays, on both', async () => {
		await sharing(FROM, TEXT);
		await asItComes(() => {
			remove(TO);
			basia.fs.put(TO, 'A new note.\n');
			basia.engine.fileCreated(TO, 1);
		});
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ [TO]: 'A new note.\n' });
	});

	test('and Arthur makes a new note of that name after it: it comes to her, and stays', async () => {
		await sharing(FROM, TEXT);
		await asItComes(() => remove(TO));
		await world.settle(3);
		expect(has(arthur)).toEqual({});
		arthur.fs.put(TO, 'His new note.\n');
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ [TO]: 'His new note.\n' });
	});

	// A guard: true before too. (Her device drops its record as the server refuses the deletion, and has the text already.)
	test('a note he moved, deleted here before the move came: his move stands, and she has the note where he moved it', async () => {
		await sharing(FROM, TEXT);
		await offline(basia);
		await arthur.fs.rename(FROM, TO);
		arthur.engine.fileRenamed(FROM, TO);
		await arthur.engine.idle();
		remove(FROM);
		await online(basia);
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ [TO]: TEXT });
	});

	// A guard: true before too.
	test('and words of his come with it, which she never saw: the note comes back with them, on both', async () => {
		await sharing(FROM, TEXT);
		let deleted: (() => boolean) | null = null;
		// He writes once the server has told her of her move, and before she asks for the text.
		asAnswered('/changes', async () => {
			await until(() => arthur.fs.files.has(TO));
			arthur.fs.put(TO, 'His words.\n' + TEXT);
			await arthur.engine.syncNow();
			deleted = asAnswered('/notes/', () => remove(TO));
		});
		await move(FROM, TO);
		await until(() => !!deleted?.());
		await world.settle(4);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ [TO]: 'His words.\n' + TEXT });
	});
});
