import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { NoteMerges, type SyncProgress } from '@oxidian/sync-client';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * What sync offers the features built on it (asked for by the PDF feature, each replacing a guess of its own):
 * the file it downloads now with its bytes so far, a feature's own merge of the notes it owns, marks of use that a
 * clean-up running at the same time can't lose, and a way to wait until queued moves are recorded.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
const merges = new NoteMerges();

/** While set, the phone's chunk downloads wait for it (a download held part-way). */
let chunksHeld: Promise<void> | null = null;
const phoneFetch: typeof fetch = Object.assign(
	async (input: RequestInfo | URL, init?: RequestInit) => {
		if (chunksHeld && String(input instanceof Request ? input.url : input).includes('/chunks/')) await chunksHeld;
		return fetch(input, init);
	},
	{ preconnect: fetch.preconnect }
);

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { merges, fetch: phoneFetch });
	await online(phone);
	await world.settle();
});

afterAll(() => world.stop());

/** Puts files on the laptop, and has the phone keep their folder on demand with each one a placeholder. */
async function placeholdersOnPhone(folder: string, files: Record<string, string | Uint8Array>): Promise<void> {
	for (const [name, content] of Object.entries(files)) laptop.fs.put(`${folder}/${name}`, content);
	await world.settle();
	await phone.engine.setDeviceMode(folder, 'demand');
	await phone.engine.evictIdle(0);
	for (const name of Object.keys(files)) expect(phone.engine.placeholderOf(`${folder}/${name}`)).not.toBeNull();
}

describe('the file being downloaded, with its bytes so far', () => {
	test('a placeholder downloaded now is named, and its bytes climb chunk by chunk to its size', async () => {
		const bytes = randomBytes(200_000, 7);
		await placeholdersOnPhone('Papers', { 'Big.pdf': bytes });
		expect(phone.engine.progress.file).toBeNull();

		const seen: { file: SyncProgress['file']; current: string | null }[] = [];
		const write = phone.fs.write.bind(phone.fs);
		phone.fs.write = (path, pieces, where) =>
			write(
				path,
				(async function* () {
					for await (const piece of pieces) {
						const now = phone.engine.progress;
						seen.push({ file: now.file, current: now.current });
						yield piece;
					}
				})(),
				where
			);
		try {
			expect(await phone.engine.downloadNow('Papers/Big.pdf')).toBe(true);
		} finally {
			phone.fs.write = write;
		}

		// Premise: the file came in several chunks, or the climb below would be one step.
		expect(seen.length).toBeGreaterThan(3);
		for (const s of seen) {
			expect(s.current).toBe('Papers/Big.pdf');
			expect(s.file?.path).toBe('Papers/Big.pdf');
			expect(s.file?.bytesTotal).toBe(bytes.length);
		}
		const done = seen.map((s) => s.file!.bytesDone);
		for (let i = 1; i < done.length; i++) expect(done[i]).toBeGreaterThan(done[i - 1]);
		expect(done.at(-1)).toBe(bytes.length);
		expect(phone.engine.progress.file).toBeNull();
		expect(phone.engine.progress.current).toBeNull();
	});

	test('a note downloaded now is named with its size, and no bytes until it is written', async () => {
		const text = '---\ntitle: Notes\n---\nAll of the body.\n';
		await placeholdersOnPhone('Readings', { 'Paper.pdf.annotations.md': text });
		const size = phone.engine.placeholderOf('Readings/Paper.pdf.annotations.md')!.size;

		const seen: { file: SyncProgress['file']; current: string | null }[] = [];
		const writeText = phone.fs.writeText.bind(phone.fs);
		phone.fs.writeText = async (path, content) => {
			if (path === 'Readings/Paper.pdf.annotations.md') seen.push({ file: phone.engine.progress.file, current: phone.engine.progress.current });
			return writeText(path, content);
		};
		try {
			expect(await phone.engine.downloadNow('Readings/Paper.pdf.annotations.md')).toBe(true);
		} finally {
			phone.fs.writeText = writeText;
		}

		expect(seen.length).toBeGreaterThan(0);
		for (const s of seen) {
			expect(s.current).toBe('Readings/Paper.pdf.annotations.md');
			expect(s.file).toEqual({ path: 'Readings/Paper.pdf.annotations.md', bytesDone: 0, bytesTotal: size });
		}
		expect(phone.fs.text('Readings/Paper.pdf.annotations.md')).toBe(text);
		expect(phone.engine.progress.file).toBeNull();
	});
});

describe("a feature's own merge of the notes it owns", () => {
	/**
	 * A note this device has open, edited in its document and saved to the disk differently while open (as an
	 * outside save does), then let go: sync merges disk and document against what Obsidian last saved.
	 * @returns the note's text on the phone after, and the conflict copies made
	 */
	async function bothChangedThenLetGo(path: string): Promise<{ text: string | undefined; conflicts: number }> {
		laptop.fs.put(path, 'one\ntwo\n');
		await world.settle();
		const conflictsBefore = phone.events.filter((e) => e.type === 'conflict').length;
		const live = (await phone.engine.openNote(path))!;
		live.text.insert(live.text.length, 'from doc\n');
		phone.fs.put(path, 'one\ntwo\nfrom disk\n');
		live.release('one\ntwo\n');
		await phone.engine.syncNow();
		return { text: phone.fs.text(path), conflicts: phone.events.filter((e) => e.type === 'conflict').length - conflictsBefore };
	}

	test('a note the feature owns is merged by its merge, given base, disk and document', async () => {
		const calls: string[][] = [];
		const stop = merges.register('PDFs', (path) => path.endsWith('.annotations.md'), (base, disk, doc, path) => {
			calls.push([base, disk, doc, path]);
			return doc + disk.slice(base.length);
		});
		try {
			const after = await bothChangedThenLetGo('Notes/Lecture.pdf.annotations.md');
			expect(calls).toEqual([['one\ntwo\n', 'one\ntwo\nfrom disk\n', 'one\ntwo\nfrom doc\n', 'Notes/Lecture.pdf.annotations.md']]);
			expect(after).toEqual({ text: 'one\ntwo\nfrom doc\nfrom disk\n', conflicts: 0 });
			await world.settle();
			expect(laptop.fs.text('Notes/Lecture.pdf.annotations.md')).toBe('one\ntwo\nfrom doc\nfrom disk\n');
		} finally {
			stop();
		}
	});

	test('a note no feature owns, or one once its merge is taken away, merges line by line: a clash is a copy', async () => {
		let called = 0;
		const stop = merges.register('PDFs', (path) => path.endsWith('.annotations.md'), (_base, _disk, doc) => {
			called++;
			return doc;
		});
		let plain: Awaited<ReturnType<typeof bothChangedThenLetGo>>;
		try {
			plain = await bothChangedThenLetGo('Notes/Plain.md');
		} finally {
			stop();
		}
		const unregistered = await bothChangedThenLetGo('Notes/Gone.pdf.annotations.md');
		expect(called).toBe(0);
		// The clash: both added a line at the same place. The disk's text goes to a copy; the document's stays.
		expect(plain).toEqual({ text: 'one\ntwo\nfrom doc\n', conflicts: 1 });
		expect(unregistered).toEqual({ text: 'one\ntwo\nfrom doc\n', conflicts: 1 });
	});
});

describe('marks of use while a clean-up runs', () => {
	test('a file marked used while a clean-up is clearing another stays, and its mark is kept', async () => {
		await placeholdersOnPhone('Race', { 'A.pdf': 'pdf A', 'B.pdf': 'pdf B' });
		expect(await phone.engine.downloadNow('Race/A.pdf')).toBe(true);
		expect(await phone.engine.downloadNow('Race/B.pdf')).toBe(true);
		const idOf = (name: string) => phone.engine.fileIdOf(`Race/${name}`)!;
		// Both last used long ago, so a mark now is a time the clean-up hasn't seen (one in the same millisecond as
		// `downloadNow`'s own mark would write the same number).
		const times = (await phone.store.get<Record<string, number>>('device-used'))!;
		await phone.store.set('device-used', { ...times, [idOf('A.pdf')]: 1, [idOf('B.pdf')]: 1 });

		// While the clean-up looks at the first of the two it clears, the other is marked used. Only once the clean-up
		// has read when each file was used: a mark made before that (a look queued ahead of it stats the files too)
		// is one the clean-up sees, and `evictIdle(0)` rightly clears a file marked a moment ago.
		let timesRead = false;
		const get = phone.store.get.bind(phone.store);
		phone.store.get = (async (key: string) => {
			if (key === 'device-used') timesRead = true;
			return get(key);
		}) as typeof phone.store.get;
		let marked: { name: string; done: Promise<void> } | null = null;
		const stat = phone.fs.stat.bind(phone.fs);
		phone.fs.stat = async (path) => {
			const name = path.match(/^Race\/([AB])\.pdf$/)?.[1];
			if (name && timesRead && !marked) {
				const other = name === 'A' ? 'B.pdf' : 'A.pdf';
				marked = { name: other, done: phone.engine.markUsed(`Race/${other}`) };
			}
			return stat(path);
		};
		let cleared: number;
		try {
			cleared = await phone.engine.evictIdle(0);
		} finally {
			phone.fs.stat = stat;
			phone.store.get = get;
		}
		const mark = marked as { name: string; done: Promise<void> } | null;
		expect(mark).not.toBeNull();
		await mark!.done;

		// The one looked at first was cleared; the one marked meanwhile wasn't.
		expect(cleared).toBeGreaterThan(0);
		expect(phone.engine.placeholderOf(`Race/${mark!.name === 'A.pdf' ? 'B.pdf' : 'A.pdf'}`)).not.toBeNull();
		expect(phone.engine.placeholderOf(`Race/${mark!.name}`)).toBeNull();
		expect(phone.fs.text(`Race/${mark!.name}`)).toBe(mark!.name === 'A.pdf' ? 'pdf A' : 'pdf B');
		const used = (await phone.store.get<Record<string, number>>('device-used'))!;
		expect(used[idOf(mark!.name)]).toBeGreaterThan(0);
		// And the next clean-up, a quiet period later, still sees the mark: it isn't idle for an hour.
		expect(await phone.engine.evictIdle(3_600_000)).toBe(0);
	});

	test('a file marked used while the clean-up reads when files were used stays, and its mark is kept', async () => {
		await placeholdersOnPhone('Race2', { 'C.pdf': 'pdf C' });
		expect(await phone.engine.downloadNow('Race2/C.pdf')).toBe(true);
		const id = phone.engine.fileIdOf('Race2/C.pdf')!;
		const times = (await phone.store.get<Record<string, number>>('device-used'))!;
		await phone.store.set('device-used', { ...times, [id]: 1 });

		// The mark is made in the middle of the clean-up's own read of the times.
		let mark: Promise<void> | null = null;
		const get = phone.store.get.bind(phone.store);
		phone.store.get = (async (key: string) => {
			if (key === 'device-used' && !mark) mark = phone.engine.markUsed('Race2/C.pdf');
			return get(key);
		}) as typeof phone.store.get;
		try {
			await phone.engine.evictIdle(0);
		} finally {
			phone.store.get = get;
		}
		expect(mark).not.toBeNull();
		await mark;
		expect(phone.engine.placeholderOf('Race2/C.pdf')).toBeNull();
		expect((await phone.store.get<Record<string, number>>('device-used'))![id]).toBeGreaterThan(1);
	});

	test('a clean-up that starts while a mark is still being written waits for it, and keeps the file', async () => {
		await placeholdersOnPhone('Race3', { 'D.pdf': 'pdf D' });
		expect(await phone.engine.downloadNow('Race3/D.pdf')).toBe(true);
		const id = phone.engine.fileIdOf('Race3/D.pdf')!;
		const times = (await phone.store.get<Record<string, number>>('device-used'))!;
		await phone.store.set('device-used', { ...times, [id]: 1 });

		// The mark's write is held; the clean-up (for files idle an hour: D's time says years) starts meanwhile.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const set = phone.store.set.bind(phone.store);
		phone.store.set = (async (key: string, value: unknown) => {
			if (key === 'device-used') await held;
			return set(key, value);
		}) as typeof phone.store.set;
		let cleanUp: Promise<number>;
		try {
			const mark = phone.engine.markUsed('Race3/D.pdf');
			await Bun.sleep(10);
			cleanUp = phone.engine.evictIdle(3_600_000);
			await Bun.sleep(50);
			release();
			await mark;
			await cleanUp;
		} finally {
			phone.store.set = set;
			release();
		}
		expect(phone.engine.placeholderOf('Race3/D.pdf')).toBeNull();
		expect((await phone.store.get<Record<string, number>>('device-used'))![id]).toBeGreaterThan(1);
	});

	test('marks made all at once are all kept', async () => {
		await placeholdersOnPhone('Many', Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${i}.pdf`, `pdf ${i}`])));
		for (let i = 0; i < 6; i++) await phone.engine.downloadNow(`Many/${i}.pdf`);
		await phone.store.set('device-used', {});
		// Started again, so sync reads the times afresh from the store (as at the app's start, when the first marks
		// come at once): each of the marks below reads them.
		await phone.engine.stop();
		await phone.engine.start();
		let reads = 0;
		const get = phone.store.get.bind(phone.store);
		phone.store.get = (async (key: string) => {
			if (key === 'device-used') reads++;
			return get(key);
		}) as typeof phone.store.get;
		try {
			await Promise.all(Array.from({ length: 6 }, (_, i) => phone.engine.markUsed(`Many/${i}.pdf`)));
		} finally {
			phone.store.get = get;
		}
		// Premise: the marks read the store, not a copy from before the restart.
		expect(reads).toBeGreaterThan(0);
		const used = (await phone.store.get<Record<string, number>>('device-used'))!;
		for (let i = 0; i < 6; i++) expect(used[phone.engine.fileIdOf(`Many/${i}.pdf`)!]).toBeGreaterThan(0);
	});
});

describe('waiting until queued moves are recorded', () => {
	test("resolves once a move queued now has run, and doesn't wait for work queued after it", async () => {
		await placeholdersOnPhone('Moves', { 'x.pdf': 'pdf x', 'z.pdf': randomBytes(50_000, 3) });
		const id = phone.engine.fileIdOf('Moves/x.pdf');
		await phone.fs.rename('Moves/x.pdf', 'Moves/y.pdf');
		phone.engine.fileRenamed('Moves/x.pdf', 'Moves/y.pdf');
		// Not recorded yet: the record is still at the old path.
		expect(phone.engine.fileIdOf('Moves/y.pdf')).toBeNull();

		let release!: () => void;
		chunksHeld = new Promise((resolve) => (release = resolve));
		const download = phone.engine.downloadNow('Moves/z.pdf');
		try {
			const recorded = await Promise.race([phone.engine.movesRecorded().then(() => 'recorded'), Bun.sleep(3000).then(() => 'timed out')]);
			expect(recorded).toBe('recorded');
			expect(phone.engine.fileIdOf('Moves/y.pdf')).toBe(id);
			expect(phone.engine.placeholderOf('Moves/y.pdf')).not.toBeNull();
			// The download queued after the move is still held.
			expect(phone.engine.placeholderOf('Moves/z.pdf')).not.toBeNull();
		} finally {
			chunksHeld = null;
			release();
		}
		expect(await download).toBe(true);
	});

	test('with no move queued, it resolves at once', async () => {
		expect(await Promise.race([phone.engine.movesRecorded().then(() => 'recorded'), Bun.sleep(50).then(() => 'waiting')])).toBe('recorded');
	});
});
