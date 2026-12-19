import { afterEach, describe, expect, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';

/**
 * Placeholders moved outside Obsidian, reported without a rename (a delete and a create, or a create alone), between
 * scans. Each case here grades a part of the check a moved placeholder waits for (`checkPlaceholdersSoon` and
 * `checkPlaceholders` in the engine) that the cases in e2e-push-path and e2e-on-demand-moves leave ungraded: a
 * burst of such moves, the settle time, the delete brake, and a move whose delete is never reported.
 *
 * → KEY: no `settle()` and no `syncNow()` on the phone once the move is made: a pass would sort the move out
 *   itself (see `scan`), so whatever the laptop shows came from the check, not from a scan.
 */
let world: World;
afterEach(() => world?.stop());

/** How long the move may take to show on the laptop: the check's one second of settling, plus a loaded machine. */
const MOVED_MS = 5_000;

/** Two notes' placeholder text: of equal length, so their placeholders' sizes match, but different content. */
const A = '---\nk: 1\n---\nbody a\n';
const D = '---\nk: 4\n---\nbody d\n';

/** A laptop and a phone of one person, both online, the phone keeping `Lib` (two notes and an image) on demand. */
async function onDemand(): Promise<{ laptop: TestDevice; phone: TestDevice }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries({ 'Lib/a.md': A, 'Lib/d.md': D, 'Lib/b.png': 'PNG b' })) laptop.fs.put(path, text);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	await world.settle();
	await phone.engine.setDeviceMode('Lib', 'demand');
	expect(await phone.engine.evictIdle(0)).toBe(3);
	expect(phone.engine.placeholderOf('Lib/a.md')).not.toBeNull();
	expect(phone.engine.placeholderOf('Lib/d.md')).not.toBeNull();
	await until(() => laptop.engine.connected && phone.engine.connected);
	return { laptop, phone };
}

/** The size and modified time the phone's sync record holds for `path` (what a moved placeholder is matched by). */
function recordOf(phone: TestDevice, path: string): { size: number; mtime: number } | undefined {
	return (phone.engine as unknown as { tree: { get(p: string): { size: number; mtime: number } | undefined } }).tree.get(path);
}

describe('a placeholder moved outside Obsidian, between scans', () => {
	test('two moved in one burst (two deletes, two creates) keep their file ids: neither goes up as a new file', async () => {
		const { laptop, phone } = await onDemand();
		const idA = laptop.engine.fileIdOf('Lib/a.md');
		const idD = laptop.engine.fileIdOf('Lib/d.md');
		await phone.fs.rename('Lib/a.md', 'Lib/Sub/a.md');
		await phone.fs.rename('Lib/d.md', 'Lib/Sub/d.md');
		// All four at once: the first goes alone, the other three gather into one burst, whose two creates would be
		// sent as a batch of new files if nothing held them back.
		phone.engine.fileDeleted('Lib/a.md');
		phone.engine.fileDeleted('Lib/d.md');
		phone.engine.fileChanged('Lib/Sub/a.md');
		phone.engine.fileChanged('Lib/Sub/d.md');

		await until(() => laptop.fs.text('Lib/Sub/a.md') === A && laptop.fs.text('Lib/Sub/d.md') === D, MOVED_MS);
		await phone.engine.idle();
		await laptop.engine.syncNow();
		expect(laptop.engine.fileIdOf('Lib/Sub/a.md')).toBe(idA);
		expect(laptop.engine.fileIdOf('Lib/Sub/d.md')).toBe(idD);
		expect(laptop.fs.files.has('Lib/a.md')).toBe(false);
		expect(laptop.fs.files.has('Lib/d.md')).toBe(false);
		expect(phone.engine.placeholderOf('Lib/Sub/a.md')).not.toBeNull();
	}, 30_000);

	test('a delete reported a moment before its create (well inside the settle time) is a move, never a delete', async () => {
		const { laptop, phone } = await onDemand();
		const id = laptop.engine.fileIdOf('Lib/a.md');
		// The disk loses the file first and gains it at the new path 300 ms later, as a tool that moves by copying
		// over the network does; its modified time is kept, as a move keeps it.
		const entry = phone.fs.files.get('Lib/a.md')!;
		phone.fs.files.delete('Lib/a.md');
		phone.engine.fileDeleted('Lib/a.md');
		await Bun.sleep(300);
		phone.fs.files.set('Lib/Sub/a.md', entry);
		phone.engine.fileChanged('Lib/Sub/a.md');

		await until(() => laptop.fs.text('Lib/Sub/a.md') === A, MOVED_MS);
		await phone.engine.idle();
		await laptop.engine.syncNow();
		expect(laptop.engine.fileIdOf('Lib/Sub/a.md')).toBe(id);
		expect(laptop.fs.files.has('Lib/a.md')).toBe(false);
		expect(phone.engine.placeholderOf('Lib/Sub/a.md')).not.toBeNull();
	}, 30_000);

	test("a placeholder gone without a word is not deleted by a check another file's move started: it waits for the scan's brake", async () => {
		const { laptop, phone } = await onDemand();
		// Give the two placeholders the same modified time, so a file matching one's size and time matches both.
		phone.fs.files.get('Lib/d.md')!.mtime = phone.fs.files.get('Lib/a.md')!.mtime;
		await phone.engine.syncNow();
		const { size, mtime } = recordOf(phone, 'Lib/a.md')!;
		expect(recordOf(phone, 'Lib/d.md')).toMatchObject({ size, mtime });
		expect(phone.engine.placeholderOf('Lib/d.md')).not.toBeNull();

		// Obsidian closed (no events), `Lib/a.md` moved and `Lib/d.md` gone; then only the create of the moved one is
		// reported. It starts a check, which lists `Lib/d.md` among its candidates (same size and time) and finds no
		// file that is it.
		await phone.fs.rename('Lib/a.md', 'Lib/Sub/a.md');
		await phone.fs.remove('Lib/d.md', false);
		phone.engine.fileChanged('Lib/Sub/a.md');

		// The check ran: the move went up.
		await until(() => laptop.fs.text('Lib/Sub/a.md') === A, MOVED_MS);
		await phone.engine.idle();
		await laptop.engine.syncNow();
		// And the placeholder nobody reported deleted is still on the server, for the scan to decide.
		expect(laptop.fs.text('Lib/d.md')).toBe(D);
	}, 30_000);

	// → NOTE: the case this stands for is a placeholder moved out of a place Obsidian doesn't watch. A hidden folder
	//   can't stage it: a note moved into one becomes a personal file and is brought down whole there (carried), so
	//   what comes back out is no placeholder. So the delete event is simply not given.
	test('a move reported by its create alone (no delete event) moves without waiting for a scan', async () => {
		const { laptop, phone } = await onDemand();
		const id = laptop.engine.fileIdOf('Lib/a.md');
		await phone.fs.rename('Lib/a.md', 'Lib/Sub/a.md');
		phone.engine.fileChanged('Lib/Sub/a.md');

		await until(() => laptop.fs.text('Lib/Sub/a.md') === A, MOVED_MS);
		await phone.engine.idle();
		await laptop.engine.syncNow();
		expect(laptop.engine.fileIdOf('Lib/Sub/a.md')).toBe(id);
		expect(phone.engine.placeholderOf('Lib/Sub/a.md')).not.toBeNull();
	}, 30_000);
});
