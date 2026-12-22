import { afterEach, describe, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, MemoryFs, MemoryStore, type LiveNote } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';
import { copies, heldLine } from './saved-meanwhile';

/**
 * A note saved while its opening waits for the server: up to three seconds, with a slow one, or with a connection that died
 * as the laptop slept. Whoever opened it takes the document for the truth, so what was saved must be in it by then.
 */

const NOTE = 'Note.md';
const note = (rent: string, end = '') => `# Budget\n\nRent is ${rent}.\n\nA line between.\n\nFood is 7.\n${end}`;

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** Holds what the server says to Basia's laptop, and lets it all through, in order. */
let line: { hold(): void; release(): void };
afterEach(() => world.stop());

/** Arthur and Basia share the note, and Basia's laptop hears nothing from the server any more. */
async function sharing(): Promise<{ restart(): Promise<TestDevice> }> {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	arthur.fs.put(NOTE, note('100'));
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('person'), personName: 'Basia', deviceName: 'laptop' }, keys);
	const held = heldLine();
	line = held;
	basia = await world.joined('Basia', info, keys, { socket: held.socket });
	await online(basia);
	await world.settle();
	await until(() => basia.engine.connected);
	expect(basia.fs.text(NOTE)).toBe(note('100'));
	return {
		/** Obsidian ended as things stand now, and started again. */
		async restart() {
			const fs = new MemoryFs();
			const store = new MemoryStore();
			for (const [path, file] of basia.fs.files) fs.files.set(path, structuredClone(file));
			for (const [key, value] of basia.store.data) store.data.set(key, structuredClone(value));
			world.devices.splice(world.devices.indexOf(basia), 1);
			void basia.engine.stop();
			basia = await world.joined('Basia', info, keys, { fs, store });
			await online(basia);
			return basia;
		}
	};
}

/** She opens the note, and saves `text` into it before the server has said a word. */
async function savesWhileOpening(text: string, meanwhile: () => Promise<void> | void = () => {}): Promise<LiveNote> {
	line.hold();
	const opening = basia.engine.openNote(NOTE);
	await Bun.sleep(100);
	basia.fs.put(NOTE, text);
	basia.engine.fileChanged(NOTE);
	await meanwhile();
	return (await opening)!;
}
/** What each has: the note, and any copy beside it. */
const texts = () => [arthur, basia].map((d) => [NOTE, ...copies(d)].map((path) => d.fs.text(path)));

describe('she saves into a note as it is opening', () => {
	for (const [answer, meanwhile] of [
		['answers a moment later', () => void setTimeout(line.release, 300)],
		['never answers: its connection died as the laptop slept', () => {}]
	] as const)
		test(`and the server ${answer}: it is in the note she gets, and everyone has it`, async () => {
			await sharing();
			const live = await savesWhileOpening(note('100', 'Her line.\n'), meanwhile);
			expect(live.text.toString()).toBe(note('100', 'Her line.\n'));
			line.release();
			live.close(() => note('100', 'Her line.\n'));
			await world.settle();
			expect(texts()).toEqual([[note('100', 'Her line.\n')], [note('100', 'Her line.\n')]]);
		}, 20_000);

	test('twice: the last save is the one that counts', async () => {
		await sharing();
		const live = await savesWhileOpening(note('100', 'Her line.\n'), async () => {
			await Bun.sleep(50);
			basia.fs.put(NOTE, note('100', 'Her other line.\n'));
			line.release();
		});
		expect(live.text.toString()).toBe(note('100', 'Her other line.\n'));
		live.close(() => note('100', 'Her other line.\n'));
		await world.settle();
		expect(texts()).toEqual([[note('100', 'Her other line.\n')], [note('100', 'Her other line.\n')]]);
	}, 20_000);

	for (const [end, how] of [
		['closes it, and sync knows what was saved', 'said'],
		['closes it, and nobody says what was saved', 'unsaid'],
		['moves on before she got it', 'released'],
		['has it open as Obsidian ends', 'ended']
	] as const)
		test(`and his change arrives in the same moment; she ${end}: both stay, for both`, async () => {
			const { restart } = await sharing();
			const hers = note('100', 'Her line.\n');
			const live = await savesWhileOpening(hers, async () => {
				arthur.fs.put(NOTE, note('40'));
				await arthur.engine.syncNow();
				await Bun.sleep(50);
				line.release();
			});
			await until(() => live.text.toString().includes('40'));
			expect(live.text.toString()).toBe(note('40', 'Her line.\n'));
			// (Her file is the editor's now: it has his change only once the editor saves.)
			expect(basia.fs.text(NOTE)).toBe(hers);

			if (how === 'said') live.close(() => hers);
			else if (how === 'unsaid') live.close();
			else if (how === 'released') live.release();
			else await restart();
			await world.settle();
			expect(texts()).toEqual([[note('40', 'Her line.\n')], [note('40', 'Her line.\n')]]);
		}, 20_000);

	test('in two panes, which get it one after the other: what is typed in the first is not undone by its older save', async () => {
		await sharing();
		line.hold();
		const opening = [basia.engine.openNote(NOTE), basia.engine.openNote(NOTE)];
		await Bun.sleep(100);
		basia.fs.put(NOTE, note('100', 'Her line.\n'));
		line.release();
		const first = (await Promise.race(opening))!;
		first.text.insert(first.text.length, 'Typed.\n');
		basia.fs.put(NOTE, first.text.toString());
		first.text.insert(first.text.length, 'And on.\n');
		const [one, two] = await Promise.all(opening);
		const third = await basia.engine.openNote(NOTE);
		const all = note('100', 'Her line.\nTyped.\nAnd on.\n');
		expect(third!.text.toString()).toBe(all);
		for (const pane of [one, two, third]) pane!.close(() => note('100', 'Her line.\nTyped.\n'));
		await world.settle();
		expect(texts()).toEqual([[all], [all]]);
	}, 20_000);

	test('and nothing was saved: her file is as it was, and nothing goes up', async () => {
		await sharing();
		line.hold();
		const opening = basia.engine.openNote(NOTE);
		setTimeout(line.release, 100);
		const { mtime } = basia.fs.files.get(NOTE)!;
		const before = basia.engine.progress.uploaded.files;
		(await opening)!.close(() => note('100'));
		await world.settle();
		expect([basia.fs.files.get(NOTE)!.mtime, basia.engine.progress.uploaded.files]).toEqual([mtime, before]);
		expect(texts()).toEqual([[note('100')], [note('100')]]);
	}, 20_000);
});
