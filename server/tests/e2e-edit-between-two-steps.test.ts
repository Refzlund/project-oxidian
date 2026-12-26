import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { SyncProgress } from '@oxidian/sync-client';
import { online } from './harness';
import { named, onServer, TellingPc, textOf, withTexts } from './telling-obsidian';

/** Another program saves files in two steps, away with the old one and here is the new one. What somebody else wrote meanwhile isn't put in between, where the program writes over it. */

setDefaultTimeout(40_000);

const FILES = ['Work/plan.md', 'Work/sheet.csv', 'Work/book.xlsx'];
const HERS = 'and what she wrote\n';
const ITS = 'and what the program wrote\n';

/** The count of what a read of the log brings, as far as this asks it (progress.ts). */
type PullCount = { view(): SyncProgress['pull'] };

/** When a program takes the files away: as the PC reads in the log that they were edited, as it begins with that, or once it has fetched it, and is about to write it. */
const MOMENTS = ['read of', 'begun with', 'fetched'] as const;

/** All these were edited on the laptop, and the program takes them away at that moment. */
async function editedAsItSaves(moment: (typeof MOMENTS)[number], goesOn: (r: TellingPc) => Promise<void>): Promise<{ r: TellingPc; ids: Record<string, string>; inBetween: string[] }> {
	const r = new TellingPc();
	await r.start();
	await r.fill(withTexts([...FILES, ...named('Kept', 20)]));
	const ids = await onServer(r.laptop, 'Work/');
	const { fs, engine } = r.pc;
	const calls = engine.api as unknown as {
		changes(from: number): Promise<{ entries: { file?: { fileId: string } }[] }>;
		noteState(id: string, ...more: unknown[]): Promise<unknown>;
		getChunk(...asked: unknown[]): Promise<unknown>;
	};
	const [changes, noteState, chunk] = [calls.changes.bind(calls), calls.noteState.bind(calls), calls.getChunk.bind(calls)];
	const away = new Set<string>();
	const goes = (paths: string[]) => {
		const there = paths.filter((path) => fs.files.has(path) && !away.has(path));
		for (const path of there) away.add(path);
		r.gone(there, 'another');
	};
	if (moment === 'begun with') {
		const steps = engine as unknown as { apply(entry: { file?: { fileId: string } }, ...more: unknown[]): Promise<void> };
		const apply = steps.apply.bind(steps);
		steps.apply = (entry, ...more) => {
			goes(FILES.filter((path) => entry.file?.fileId === ids[path]));
			return apply(entry, ...more);
		};
	}
	if (moment === 'fetched') {
		calls.noteState = async (id, ...more) => {
			const state = await noteState(id, ...more);
			goes(FILES.filter((path) => ids[path] === id));
			return state;
		};
		calls.getChunk = async (...asked) => {
			const piece = await chunk(...asked);
			goes(FILES.filter((path) => !path.endsWith('.md')));
			return piece;
		};
	}
	const inBetween: string[] = [];
	const { progressOf } = engine as unknown as { progressOf: { pull: PullCount | null } };
	const counts = new Set<PullCount>();
	calls.changes = async (from) => {
		const page = await changes(from);
		if (progressOf.pull) counts.add(progressOf.pull);
		if (moment === 'read of') goes(FILES.filter((path) => page.entries.some(({ file }) => file?.fileId === ids[path])));
		return page;
	};
	for (const path of FILES) {
		r.laptop.fs.put(path, textOf(path) + HERS);
		r.laptop.engine.fileChanged(path);
	}
	for (let waited = 0; away.size < FILES.length && waited < 20_000; waited += 20) await Bun.sleep(20);
	expect(away.size).toBe(FILES.length);
	await Bun.sleep(500);
	inBetween.push(...FILES.filter((path) => fs.files.has(path)));
	// (What waits is done, as far as that read of the log goes: its count comes to an end.)
	const read = [...counts].flatMap((count) => count.view() ?? []);
	expect(read).not.toBeEmpty();
	expect(read.map(({ done, bytesDone }) => [done, bytesDone])).toEqual(read.map(({ total, bytesTotal }) => [total, bytesTotal]));
	await goesOn(r);
	return { r, ids, inBetween };
}

/** Which of the files have a text with these words, or a copy beside them has. */
const withWords = ({ laptop: { fs } }: TellingPc, words: string) => FILES.filter((path) => [...fs.files.keys()].some((at) => at.startsWith(path.slice(0, path.lastIndexOf('.'))) && fs.text(at)!.includes(words)));

for (const moment of MOMENTS) describe(`an edit from elsewhere that is ${moment} as a program takes the file away`, () => {
	test('waits for the new one, and nothing of either is lost', async () => {
		const { r, ids, inBetween } = await editedAsItSaves(moment, async (r) => {
			for (const path of FILES) r.make(path, textOf(path) + ITS);
			await r.waited();
		});
		try {
			expect(inBetween).toEqual([]);
			expect(withWords(r, HERS)).toEqual(FILES);
			expect(withWords(r, ITS)).toEqual(FILES);
			expect(await onServer(r.laptop, 'Work/')).toMatchObject(ids);
			expect([r.asked, r.state, (await r.pc.store.get<unknown[]>('retry-remote')) ?? []]).toEqual([[], 'idle', []]);
		} finally {
			await r.world.stop();
		}
	});

	test('brings the file back when no new one comes', async () => {
		const { r, ids, inBetween } = await editedAsItSaves(moment, async ({ pc }) => {
			// (By itself: nothing is asked to look here.)
			for (let waited = 0; !FILES.every((path) => pc.fs.files.has(path)) && waited < 20_000; waited += 50) await Bun.sleep(50);
		});
		try {
			expect(inBetween).toEqual([]);
			await r.waited();
			for (const { fs } of [r.pc, r.laptop]) expect(FILES.map((path) => fs.text(path))).toEqual(FILES.map((path) => textOf(path) + HERS));
			expect(await onServer(r.laptop, 'Work/')).toEqual(ids);
			expect([r.asked, r.state, (await r.pc.store.get<unknown[]>('retry-remote')) ?? []]).toEqual([[], 'idle', []]);
		} finally {
			await r.world.stop();
		}
	});
});

for (const fails of [false, true]) test(`a note that a program took away, written in elsewhere, whose folder is renamed here, is there with those words after Obsidian was closed in between${fails ? ', also when a request fails then' : ''}`, async () => {
	const r = new TellingPc();
	r.quiet = 8_000;
	try {
		await r.start();
		const basia = await r.world.join(await r.laptop.engine.api.invite('person'), 'Basia', 'her laptop', 'Basia');
		await online(basia);
		const [note, beside] = ['Work/plan.md', 'Work/other.md'];
		await r.fill(withTexts([note, beside, ...named('Kept', 20)]));
		await r.world.settle();
		const { [note]: id } = await onServer(r.laptop, 'Work/');

		r.gone([note], 'another');
		await Bun.sleep(300);
		basia.fs.put(note, textOf(note) + HERS);
		basia.engine.fileChanged(note);
		await Bun.sleep(1_500);
		await r.pc.fs.rename(beside, beside.replace('Work', 'Food'));
		r.pc.engine.folderRenamed('Work', 'Food');
		await Bun.sleep(1_500);

		r.quiet = 1_500;
		const { fetch } = r as unknown as { fetch: (url: string, init?: RequestInit) => Promise<Response> };
		let failing = fails;
		Object.assign(r, {
			fetch: (url: string, init?: RequestInit) => {
				if (!failing || !String(url).includes(`notes/${id}`)) return fetch(url, init);
				failing = false;
				return Promise.reject(new TypeError('no network'));
			}
		});
		await r.opened();
		await r.waited();
		await r.pc.engine.syncNow();
		await r.waited();
		expect(failing).toBe(false);
		expect(await onServer(r.laptop, 'Food/')).toMatchObject({ [note.replace('Work', 'Food')]: id });
		for (const { fs } of [r.pc, basia]) expect(fs.text(note.replace('Work', 'Food'))).toBe(textOf(note) + HERS);
		expect(r.asked).toEqual([]);
	} finally {
		await r.world.stop();
	}
});
