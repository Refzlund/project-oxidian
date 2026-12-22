import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import type { LiveNote } from '@oxidian/sync-client';
import { onDemand, settle, startFrom, stateOf, type OnDemand, type Run } from './closed-midway';
import { until } from './harness';

/*
	What sync keeps of its own on a device, the documents of its notes first of all, goes into a store that can refuse a
	write: its disk is full, or the system gives an app no more room. The words are in the note's file and in memory then,
	and nothing may count on the store having them.
*/

const PATH = 'Library/Plain.md';
let on: OnDemand;
let basia: Run;
beforeEach(async () => {
	on = await onDemand();
	basia = startFrom(on.whole, on.pairing);
	await basia.ready;
}, 30_000);
afterEach(async () => {
	basia.end();
	await on.world.stop();
});

/** Has Basia's store refuse the keys `refuses` says; returns those it refused so far. */
function refusing(refuses: (key: string) => boolean): string[] {
	const { set } = basia.store as { set: (key: string, value: unknown, sure?: boolean) => Promise<void> };
	const refused: string[] = [];
	Object.assign(basia.store, {
		async set(key: string, value: unknown, sure?: boolean) {
			if (!refuses(key)) return set.call(basia.store, key, value, sure);
			refused.push(key);
			throw new Error('The disk is full');
		}
	});
	return refused;
}
/** Refuses only the next document. */
const refusingOne = () => {
	let left = 1;
	return refusing((key) => key.startsWith('doc:') && left-- > 0);
};

/** What the store has of a note's document. */
function keptOf(run: Run, path = PATH): string {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, run.store.data.get(`doc:${run.engine.fileIdOf(path)}`) as Uint8Array);
	return textOf(doc).toString();
}
const saidBy = (run: Run) => run.events.map((e) => (e.type === 'error' ? (e.value as { path?: string; message: string }).message : e.type));
/** The note on both devices, and any copy beside it. */
const notes = (run: Run) => [run.fs, on.arthur.fs].map((fs) => [...fs.files.keys()].filter((p) => p.startsWith('Library/Plain')).map((p) => fs.text(p)));
/** Everyone's note, with no copy beside it, and nothing left to put right. */
async function expectNote(run: Run, text: string): Promise<void> {
	expect(notes(run)).toEqual([[text], [text]]);
	expect(keptOf(run)).toBe(text);
	const { state, incomplete } = run.engine.progress;
	expect([state, incomplete.failed]).toEqual(['idle', 0]);
}
/** Starts Basia's device again, with room in its store. */
async function again(): Promise<Run> {
	const next = startFrom(stateOf(basia), on.pairing);
	basia = next;
	await next.ready;
	await settle(on, next, 2);
	return next;
}

const KEPT = "Its changes couldn't be kept on this device (The disk is full). Trying again.";

describe('the store refuses one write of one note', () => {
	test('saved by another program: told once, and that note and the others go on as before', async () => {
		const refused = refusingOne();
		basia.fs.put(PATH, 'just text\nfirst\n');
		await settle(on, basia, 1);
		expect(refused).toHaveLength(1);
		basia.fs.put(PATH, 'just text\nfirst\nsecond\n');
		basia.fs.put('Notes/2.md', 'Hers\n');
		on.arthur.fs.put('Notes/3.md', 'His\n');
		await settle(on, basia, 2);
		await expectNote(basia, 'just text\nfirst\nsecond\n');
		expect([on.arthur.fs.text('Notes/2.md'), basia.fs.text('Notes/3.md')]).toEqual(['Hers\n', 'His\n']);
		expect(saidBy(basia)).toEqual([KEPT]);
		await basia.engine.stop();
		await expectNote(await again(), 'just text\nfirst\nsecond\n');
	}, 60_000);

	test('typed in an open note: what is typed next is kept, and closing the note writes its file', async () => {
		const live = (await basia.engine.openNote(PATH))!;
		const refused = refusingOne();
		live.text.insert(live.text.length, 'first\n');
		await settle(on, basia, 1);
		expect(refused).toHaveLength(1);
		live.text.insert(live.text.length, 'second\n');
		await settle(on, basia, 1);
		live.close(() => 'just text\n');
		await settle(on, basia, 2);
		await expectNote(basia, 'just text\nfirst\nsecond\n');
		expect(saidBy(basia)).toEqual([KEPT]);
	}, 60_000);

	test('the last change of all: kept a moment later, with nothing else done', async () => {
		const live = (await basia.engine.openNote(PATH))!;
		refusingOne();
		live.text.insert(live.text.length, 'last\n');
		await Bun.sleep(1500);
		expect(keptOf(basia)).toBe('just text\nlast\n');
	}, 60_000);
});

describe('the store refuses the list of notes with words not sent, and Obsidian ends before it is tried again', () => {
	for (const [how, write] of [
		['saved in a note that is not open', async () => {}],
		['typed in an open one', async () => void (await basia.engine.openNote(PATH))!.text.insert(10, 'first\n')]
	] as const)
		test(`words ${how}, with no connection: they go up at the next start`, async () => {
			basia.unplug();
			const refused = refusing((key) => key === 'edited-notes');
			await write();
			basia.fs.put(PATH, 'just text\nfirst\n');
			basia.engine.fileChanged(PATH);
			await basia.engine.idle();
			await Bun.sleep(50);
			expect(refused.length).toBeGreaterThan(0);
			basia.end();
			await expectNote(await again(), 'just text\nfirst\n');
		});
});

const OTHER = 'Notes/Other.md';

// The way it goes with a connection: what is typed is with everyone at once, and only this device doesn't have it.
describe('the store refuses the list alone, with a connection, and Obsidian ends before it is tried again', () => {
	/** Her editor has the note as its document has it, and Obsidian saves it. */
	async function saves(path: string, live: LiveNote): Promise<void> {
		basia.fs.put(path, live.text.toString());
		basia.engine.fileChanged(path);
		await Bun.sleep(100);
	}

	test('his words in a note she only looks at, while she types in another: each is there once, on both', async () => {
		on.arthur.fs.put(OTHER, 'other\n');
		await settle(on, basia, 2);
		expect(basia.fs.text(OTHER)).toBe('other\n');
		const [hers, his] = [(await basia.engine.openNote(PATH))!, (await basia.engine.openNote(OTHER))!];
		const refused = refusing((key) => key === 'edited-notes');
		hers.text.insert(hers.text.length, 'her words\n');
		await saves(PATH, hers);
		on.arthur.fs.put(OTHER, 'other\nhis words\n');
		await on.arthur.engine.syncNow();
		await until(() => his.text.toString().includes('his words'));
		await saves(OTHER, his);
		await until(() => on.arthur.fs.text(PATH) === 'just text\nher words\n');
		expect(refused.length).toBeGreaterThan(0);
		basia.end();
		await expectNote(await again(), 'just text\nher words\n');
		for (const { fs } of [basia, on.arthur]) expect(fs.text(OTHER)).toBe('other\nhis words\n');
	});
});

describe('the store refuses the list alone, and words typed with no connection go up once it is back', () => {
	test('Obsidian ends before the list is tried again: they are there once, on both', async () => {
		const live = (await basia.engine.openNote(PATH))!;
		basia.unplug();
		await until(() => !basia.engine.connected);
		const refused = refusing((key) => key === 'edited-notes');
		live.text.insert(live.text.length, 'her words\n');
		basia.fs.put(PATH, live.text.toString());
		basia.engine.fileChanged(PATH);
		await basia.engine.idle();
		expect([refused.length > 0, keptOf(basia)]).toEqual([true, 'just text\n']);
		// (Its next try is a minute away by then, as it has been refused for a while.)
		(basia.engine as unknown as { notes: { cancelRetry(): void } }).notes.cancelRetry();
		basia.plugIn();
		await until(() => on.arthur.fs.text(PATH) === 'just text\nher words\n');
		await Bun.sleep(100);
		basia.end();
		await expectNote(await again(), 'just text\nher words\n');
	});
});

describe('the store refuses everything for a moment, and then has room again', () => {
	// → GOTCHA: no whole pass here (`settle`): it asks for every note's document again, and hides one that nothing tries.
	test('his words come into a note she has open: they are kept a few seconds later, and once for everyone after Obsidian ended', async () => {
		on.arthur.fs.put(OTHER, 'other\n');
		await settle(on, basia, 2);
		const live = (await basia.engine.openNote(PATH))!;
		let full = true;
		const refused = refusing(() => full);
		on.arthur.fs.put(PATH, 'just text\nhis words\n');
		await on.arthur.engine.syncNow();
		await until(() => live.text.toString().includes('his words'));
		basia.fs.put(PATH, live.text.toString());
		basia.engine.fileChanged(PATH);
		// (Her own, in another note: the list of what isn't sent is refused with it.)
		basia.fs.put(OTHER, 'other\nher words\n');
		basia.engine.fileChanged(OTHER);
		await until(() => refused.includes('edited-notes'));
		await Bun.sleep(1200);
		full = false;
		await until(() => keptOf(basia) === 'just text\nhis words\n', 8_000);
		await until(() => keptOf(basia, OTHER) === 'other\nher words\n', 8_000);
		basia.end();
		await expectNote(await again(), 'just text\nhis words\n');
		for (const { fs } of [basia, on.arthur]) expect(fs.text(OTHER)).toBe('other\nher words\n');
	}, 40_000);
});

describe('words written with no connection, in a note whose document the store refuses', () => {
	for (const how of ['typed in a tab, which is closed', 'saved by another program'] as const)
		for (const times of [1, Infinity])
			test(`${how}, refused ${times === 1 ? 'once' : 'until Obsidian ends'}: they are still there when Arthur changes the note later`, async () => {
				const live = how === 'saved by another program' ? null : (await basia.engine.openNote(PATH))!;
				await basia.engine.idle();
				basia.unplug();
				let left = times;
				refusing((key) => key.startsWith('doc:') && left-- > 0);
				const text = 'just text\nher words\n';
				live?.text.insert(live.text.length, 'her words\n');
				basia.fs.put(PATH, text);
				live?.close(() => text);
				await basia.engine.syncNow();
				basia.end();
				const next = await again();
				on.arthur.fs.put(PATH, `his line\n${on.arthur.fs.text(PATH)}`);
				await settle(on, next, 3);
				await expectNote(next, `his line\n${text}`);
			}, 60_000);
});

describe('the store has no room any more', () => {
	test('for one note: no change of that note is written to its file, and the others go on', async () => {
		let full = true;
		const id = basia.engine.fileIdOf(PATH);
		refusing((key) => full && key === `doc:${id}`);
		on.arthur.fs.put(PATH, 'just text\nhis\n');
		on.arthur.fs.put('Notes/3.md', 'His\n');
		await settle(on, basia, 2);
		expect([basia.fs.text(PATH), basia.fs.text('Notes/3.md')]).toEqual(['just text\n', 'His\n']);
		const { state, incomplete } = basia.engine.progress;
		expect([state, incomplete.sample.map((s) => s.path)]).toEqual(['incomplete', [PATH]]);
		full = false;
		await settle(on, basia, 2);
		await expectNote(basia, 'just text\nhis\n');
	}, 60_000);

	test('for one note typed in: everyone gets the words, and it says that they are not kept here', async () => {
		let full = true;
		const live = (await basia.engine.openNote(PATH))!;
		refusing((key) => full && key.startsWith('doc:'));
		live.text.insert(live.text.length, 'typed\n');
		await settle(on, basia, 2);
		expect(on.arthur.fs.text(PATH)).toBe('just text\ntyped\n');
		const { state, incomplete } = basia.engine.progress;
		expect([state, incomplete.failed, incomplete.sample]).toEqual(['incomplete', 1, [{ path: PATH, message: KEPT }]]);
		full = false;
		live.text.insert(live.text.length, 'more\n');
		await settle(on, basia, 1);
		live.close(() => 'just text\n');
		await settle(on, basia, 1);
		await expectNote(basia, 'just text\ntyped\nmore\n');
	}, 60_000);

	test('for one note both changed at once: one conflict copy, however long it goes on', async () => {
		let full = true;
		const id = basia.engine.fileIdOf(PATH);
		refusing((key) => full && key === `doc:${id}`);
		on.arthur.fs.put(PATH, 'his text\n');
		await settle(on, basia, 1);
		// (His is in the note's document, and can't be written to her file yet.)
		expect(basia.fs.text(PATH)).toBe('just text\n');
		basia.fs.put(PATH, 'her text\n');
		await settle(on, basia, 4);
		expect(notes(basia)).toEqual([['her text\n'], ['his text\n']]);
		full = false;
		await settle(on, basia, 3);
		for (const texts of notes(basia)) expect(texts.sort()).toEqual(['her text\n', 'his text\n']);
		expect(saidBy(basia).filter((said) => said.includes('conflict'))).toEqual(['conflict']);
	}, 60_000);

	const TEXT = 'just text\nfirst\nsecond\n';
	/** Two lines come into the note, Arthur changes another one, and the note is closed: all with no room for anything. */
	async function withNoRoom(how: 'saved by another program' | 'typed in an open note'): Promise<{ room: () => void }> {
		let full = false;
		const live = how === 'typed in an open note' ? (await basia.engine.openNote(PATH))! : null;
		const refused = refusing(() => full);
		full = true;
		let text = 'just text\n';
		for (const line of ['first\n', 'second\n']) {
			live?.text.insert(live.text.length, line);
			// (An open note is saved by Obsidian.)
			basia.fs.put(PATH, (text += line));
			await settle(on, basia, 1);
		}
		on.arthur.fs.put('Notes/3.md', 'His\n');
		await settle(on, basia, 1);
		live?.close(() => text);
		await settle(on, basia, 1);
		expect(refused.length).toBeGreaterThan(0);
		expect(basia.engine.progress.state).toBe('incomplete');
		expect(basia.fs.text(PATH)).toBe(TEXT);
		return { room: () => (full = false) };
	}

	for (const how of ['saved by another program', 'typed in an open note'] as const) {
		test(`for anything, a note ${how}: all is right once there is room`, async () => {
			const { room } = await withNoRoom(how);
			room();
			await settle(on, basia, 3);
			await expectNote(basia, TEXT);
			expect(basia.fs.text('Notes/3.md')).toBe('His\n');
		}, 60_000);

		test(`for anything, a note ${how}: nothing is lost by a restart before there is room`, async () => {
			const { room } = await withNoRoom(how);
			await basia.engine.stop();
			room();
			const next = await again();
			await settle(on, next, 1);
			expect(next.fs.text('Notes/3.md')).toBe('His\n');
			if (how === 'saved by another program') return expectNote(next, TEXT);
			// → NOTE: whatever is in an open note then and not in the store comes twice, for everyone: her words that went to
			//   everyone as she typed, and what others wrote in it meanwhile. Her file has it all, and nothing of hers tells that
			//   the server has it too. No earlier version did better.
			const [hers, his] = notes(next);
			expect(hers).toEqual(his);
			expect(hers).toHaveLength(1);
			expect(hers[0]!.replaceAll('first\nsecond\n', '')).toBe('just text\n');
		}, 60_000);
	}
});
