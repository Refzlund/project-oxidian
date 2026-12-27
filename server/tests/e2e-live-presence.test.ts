import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';

/**
 * A file's presence alone (`openPresence`): a PDF's pointers go by the PDF and what is in hand by its annotations note,
 * in one message, whether that note is there yet or not. It's an awareness with no document, so any file the person
 * may read has one, the file goes on syncing as a file (sync doesn't hold it, as it holds a note an editor has open),
 * and someone who may only read it is in it too, told so.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	laptop.fs.put('Papers/Paper.pdf', new Uint8Array([37, 80, 68, 70, 1, 2, 3]));
	laptop.fs.put('Private/Secret.pdf', new Uint8Array([37, 80, 68, 70, 9]));
	await laptop.engine.api.setRules([
		{ id: 'ro', filter: 'file.inFolder("Papers")', who: 'everyone', level: 'read' },
		{ id: 'hidden', filter: 'file.inFolder("Private")', who: 'everyone', level: 'hidden' }
	]);
	await world.settle();
});
afterAll(() => world.stop());

const sees = (d: { awareness: { getStates(): Map<number, Record<string, unknown>> } }, name: string, check: (s: Record<string, unknown>) => boolean) =>
	[...d.awareness.getStates().values()].some((s) => (s.user as { name?: string } | undefined)?.name === name && check(s));

describe("a PDF's presence", () => {
	test('two devices with the PDF open see each other’s pointer, with no companion note, and the reader is told it reads', async () => {
		expect(basia.fs.files.has('Papers/Paper.pdf')).toBe(true);
		const a = (await laptop.engine.openPresence('Papers/Paper.pdf'))!;
		const b = (await basia.engine.openPresence('Papers/Paper.pdf'))!;
		await until(() => a.answered && b.answered);
		expect(a.level).toBe('edit');
		expect(b.level).toBe('read');
		a.awareness.setLocalStateField('place', { kind: 'pdf', at: [1, 100, 200], selected: [] });
		await until(() => sees(b, 'Arthur', (s) => (s.place as { at?: number[] } | undefined)?.at?.[1] === 100));
		// Someone who may only read is there too: their pointer reaches the others.
		b.awareness.setLocalStateField('place', { kind: 'pdf', at: [2, 5, 6], selected: [] });
		await until(() => sees(a, 'Basia', (s) => (s.place as { at?: number[] } | undefined)?.at?.[0] === 2));
		// Closing takes the place away from the others at once.
		b.close();
		await until(() => !sees(a, 'Basia', () => true));
		a.close();
	});

	test('someone whose app goes is gone for the others at once, in every file, and there again if it stayed', async () => {
		const path = 'Papers/Plan.md';
		laptop.fs.put(path, 'a plan\n');
		await world.settle();
		const [a, b] = [(await laptop.engine.openPresence('Papers/Paper.pdf'))!, (await basia.engine.openPresence('Papers/Paper.pdf'))!];
		const [noteA, noteB] = [(await laptop.engine.openNote(path))!, (await basia.engine.openNote(path))!];
		await until(() => a.answered && b.answered && !!noteA.answered && !!noteB.answered);
		a.awareness.setLocalStateField('place', { kind: 'pdf', at: [1, 1, 1], selected: [] });
		noteA.awareness.setLocalStateField('cursor', { at: 1 });
		await until(() => sees(b, 'Arthur', (s) => !!s.place) && sees(noteB, 'Arthur', (s) => !!s.cursor));

		noteA.text.insert(0, 'My last word. ');
		laptop.engine.goingAway();
		await until(() => !sees(b, 'Arthur', () => true) && !sees(noteB, 'Arthur', () => true), 1000);
		expect(noteB.text.toString()).toStartWith('My last word. ');

		a.awareness.setLocalStateField('place', { kind: 'pdf', at: [1, 2, 2], selected: [] });
		await until(() => sees(b, 'Arthur', (s) => !!s.place));
		for (const open of [a, b, noteA, noteB]) open.close();
	});

	test('the PDF still syncs as a file while its presence is open', async () => {
		const a = (await laptop.engine.openPresence('Papers/Paper.pdf'))!;
		const b = (await basia.engine.openPresence('Papers/Paper.pdf'))!;
		await until(() => a.answered && b.answered);
		laptop.fs.put('Papers/Paper.pdf', new Uint8Array([37, 80, 68, 70, 4, 5, 6, 7]));
		await world.settle();
		expect(basia.fs.files.get('Papers/Paper.pdf')?.bytes).toEqual(new Uint8Array([37, 80, 68, 70, 4, 5, 6, 7]));
		a.close();
		b.close();
	});

	test('a file hidden from someone has no presence for them, and nothing of the others reaches them', async () => {
		const a = (await laptop.engine.openPresence('Private/Secret.pdf'))!;
		await until(() => a.answered);
		a.awareness.setLocalStateField('place', { kind: 'pdf', at: [1, 1, 1], selected: [] });
		// Basia has no such file: nothing to open.
		expect(basia.fs.files.has('Private/Secret.pdf')).toBe(false);
		expect(await basia.engine.openPresence('Private/Secret.pdf')).toBe(null);
		a.close();
	});

	test('what is in hand on a PDF comes with the pointer in one message, before its annotations note is there, as it comes and after', async () => {
		laptop.fs.put('Drafts/Plan.pdf', new Uint8Array([37, 80, 68, 70, 8]));
		await world.settle();
		const [a, b] = [(await laptop.engine.openPresence('Drafts/Plan.pdf'))!, (await basia.engine.openPresence('Drafts/Plan.pdf'))!];
		await until(() => a.answered && b.answered);
		const stateOf = () => [...b.awareness.getStates().values()].find((s) => (s.user as { name?: string } | undefined)?.name === 'Arthur');
		// (His first word of himself may come after the answers: it isn't one of those counted.)
		await until(() => !!stateOf());
		let updates = 0;
		b.awareness.on('update', () => updates++);
		/** Sets Arthur's pointer, with a text in hand or without, and waits for Basia to have both. */
		const shares = async (page: number, text: string | null) => {
			const draft = text === null ? null : { kind: 'pdf', seq: page, t: page, at: page, state: 'held', body: { g: 'text', put: [{ id: 'x', text }], gone: [] } };
			const next = { ...a.awareness.getLocalState(), place: { kind: 'pdf', at: [page, 1, 1], selected: text === null ? [] : ['x'] }, motion: { seq: 1, at: page, samples: [[page, page, 1, 1]] }, draft };
			updates = 0;
			a.awareness.setLocalState(next);
			await until(() => (stateOf()?.place as { at?: number[] } | undefined)?.at?.[0] === page);
			expect(stateOf()).toEqual(next);
			expect(updates).toBe(1);
		};
		await shares(1, 'one');
		await shares(2, null);
		// (One with marks goes to her at once, `pdf-note-joins.ts`; an empty one waits, as any does.)
		laptop.fs.put('Drafts/Plan.pdf.annotations.md', '\n');
		await world.settle(1, false);
		expect(basia.fs.files.has('Drafts/Plan.pdf.annotations.md')).toBe(false);
		await shares(3, 'three');
		await world.settle();
		expect(basia.fs.files.has('Drafts/Plan.pdf.annotations.md')).toBe(true);
		await shares(4, 'four');
		await shares(5, null);
		a.close();
		b.close();
	});

	test("a note's own live document is untouched by a presence opened beside it", async () => {
		laptop.fs.put('Papers/Notes.md', 'one\n');
		await laptop.engine.api.setRules([]);
		await world.settle();
		const presence = (await laptop.engine.openPresence('Papers/Paper.pdf'))!;
		const note = (await laptop.engine.openNote('Papers/Notes.md'))!;
		const theirs = (await basia.engine.openNote('Papers/Notes.md'))!;
		note.text.insert(note.text.length, 'two\n');
		await until(() => theirs.text.toString() === 'one\ntwo\n');
		note.close();
		theirs.close();
		presence.close();
		await world.settle();
		expect(basia.fs.text('Papers/Notes.md')).toBe('one\ntwo\n');
	});
});
