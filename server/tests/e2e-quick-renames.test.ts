import { afterEach, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/**
 * Renames the vault reports faster than sync runs them: every one is queued, and by the time the first runs the
 * disk already shows the last. The look that follows each rename (at its new name) then finds the file gone, moved on
 * by a rename still queued behind it. That must not delete the file: the queued rename moves it, keeping its id
 * (its history and sharing). A file deleted there instead would come back from the later rename as a new file.
 */
let world: World;
afterEach(() => world?.stop());

/** A device with `files` synced, alone: what its own renames do is what the test reads. */
async function device(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await online(laptop);
	await laptop.engine.syncNow();
	return laptop;
}

/** Renames each pair on disk and reports it, all before sync runs any of them. */
async function renames(d: TestDevice, pairs: [string, string][]): Promise<void> {
	for (const [from, to] of pairs) {
		await d.fs.rename(from, to);
		d.engine.fileRenamed(from, to);
	}
	await d.engine.syncNow();
	await d.engine.syncNow();
}

/** The server's live files, path to file id. */
async function onServer(d: TestDevice): Promise<Record<string, string>> {
	const files = (await d.engine.api.snapshot()).files.filter((f) => !f.deleted);
	return Object.fromEntries(files.map((f) => [f.path, f.fileId]));
}

for (const ext of ['csv', 'md'])
	test(`.${ext}: renamed twice in a row (a to b, b to c) before sync ran either: one file, its id kept`, async () => {
		const laptop = await device({ [`a.${ext}`]: 'a\n' });
		const id = laptop.engine.fileIdOf(`a.${ext}`);
		await renames(laptop, [
			[`a.${ext}`, `b.${ext}`],
			[`b.${ext}`, `c.${ext}`]
		]);

		expect(laptop.fs.text(`c.${ext}`)).toBe('a\n');
		expect(await onServer(laptop)).toEqual({ [`c.${ext}`]: id! });
	}, 30_000);

for (const ext of ['csv', 'md'])
	test(`.${ext}: two files swapped by three quick renames (through a temporary name): each keeps its id`, async () => {
		const laptop = await device({ [`p.${ext}`]: 'p\n', [`q.${ext}`]: 'q\n' });
		const ids = { p: laptop.engine.fileIdOf(`p.${ext}`)!, q: laptop.engine.fileIdOf(`q.${ext}`)! };
		await renames(laptop, [
			[`p.${ext}`, `tmp.${ext}`],
			[`q.${ext}`, `p.${ext}`],
			[`tmp.${ext}`, `q.${ext}`]
		]);

		expect(laptop.fs.text(`p.${ext}`)).toBe('q\n');
		expect(laptop.fs.text(`q.${ext}`)).toBe('p\n');
		expect(await onServer(laptop)).toEqual({ [`p.${ext}`]: ids.q, [`q.${ext}`]: ids.p });
	}, 30_000);
