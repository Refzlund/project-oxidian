import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * A note made, renamed, moved into a folder and deleted on one device, as the real-Obsidian rig does it (S4): its
 * delete must reach the person's other device and another person's, through the push alone, whatever the spacing
 * of the steps (all at once, a few ms apart, or each waiting until the others have seen the one before).
 */
let world: World;
afterEach(() => world?.stop());

const PUSHED_MS = 3_000;

/** Basia's desktop (the sender) and laptop, and Cyril, another person; all connected. */
async function three(): Promise<{ desktop: TestDevice; laptop: TestDevice; cyril: TestDevice }> {
	world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
	const desktop = await world.setup('Basia');
	await online(desktop);
	const laptop = await world.join(await desktop.engine.api.invite('device'), 'Basia', "Basia's laptop");
	await online(laptop);
	const cyril = await world.join(await desktop.engine.api.invite('person'), 'Cyril', "Cyril's desktop", 'Cyril');
	await online(cyril);
	await world.settle();
	await until(() => desktop.engine.connected && laptop.engine.connected && cyril.engine.connected);
	return { desktop, laptop, cyril };
}

/** The four steps on the sender's disk and engine, as Obsidian reports them. `between` runs after each step. */
async function steps(d: TestDevice, n: number, between: (step: string, path: string) => Promise<void>): Promise<string> {
	const p1 = `Live/new-${n}.md`;
	const p2 = `Live/renamed-${n}.md`;
	const p3 = `Live/moved/renamed-${n}.md`;
	d.fs.put(p1, 'hello');
	d.engine.fileChanged(p1);
	await between('create', p1);
	await d.fs.rename(p1, p2);
	d.engine.fileRenamed(p1, p2);
	await between('rename', p2);
	await d.fs.rename(p2, p3);
	d.engine.fileRenamed(p2, p3);
	await between('move', p3);
	await d.fs.remove(p3, false);
	d.engine.fileDeleted(p3);
	return p3;
}

/** After the steps, the note is gone on all three devices, and the server has it deleted, within the push's time. */
async function goneEverywhere(desktop: TestDevice, others: TestDevice[], p3: string): Promise<void> {
	const start = Date.now();
	await until(() => others.every((o) => !o.fs.files.has(p3) && ![...o.fs.files.keys()].some((k) => k.includes('renamed-') || k.includes('new-'))), PUSHED_MS + LIMITS.holdMs);
	console.log(`gone everywhere ${Date.now() - start} ms after the delete`);
	await desktop.engine.idle();
	expect([...desktop.fs.files.keys()].filter((k) => k.startsWith('Live/'))).toEqual([]);
	const listed = (await desktop.engine.api.snapshot()).files.filter((f) => f.path.startsWith('Live/'));
	expect(listed).toEqual([]);
	for (const d of [desktop, ...others]) expect(d.events.filter((e) => e.type === 'conflict' || e.type === 'error')).toEqual([]);
}

test('all four steps at once', async () => {
	const { desktop, laptop, cyril } = await three();
	const p3 = await steps(desktop, 1, async () => {});
	await goneEverywhere(desktop, [laptop, cyril], p3);
}, 60_000);

for (const gap of [1, 5, 20, 50]) {
	test(`each step ${gap} ms after the last`, async () => {
		const { desktop, laptop, cyril } = await three();
		const p3 = await steps(desktop, 10 + gap, () => Bun.sleep(gap));
		await goneEverywhere(desktop, [laptop, cyril], p3);
	}, 60_000);
}

test("each step once the other devices show the last (the rig's pacing): the delete reaches both", async () => {
	const { desktop, laptop, cyril } = await three();
	const p3 = await steps(desktop, 99, async (step, path) => {
		// Cyril gets a new note only after the 30-second hold; the rig waited for it, so the server's clock moves on.
		if (step === 'create') {
			await desktop.engine.idle();
			world.server.advance(LIMITS.holdMs + 1_000);
		}
		await until(() => laptop.fs.files.has(path) && cyril.fs.files.has(path), PUSHED_MS + 5_000).catch((e) => {
			console.log(`after ${step}: laptop ${[...laptop.fs.files.keys()].filter((k) => k.startsWith('Live'))} cyril ${[...cyril.fs.files.keys()].filter((k) => k.startsWith('Live'))}`);
			throw e;
		});
	});
	const start = Date.now();
	await until(() => !laptop.fs.files.has(p3) && !cyril.fs.files.has(p3), PUSHED_MS);
	console.log(`the delete reached both in ${Date.now() - start} ms`);
	await goneEverywhere(desktop, [laptop, cyril], p3);
}, 60_000);
