import { afterEach, expect, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';

/*
	A note renamed here while the engine's queue is busy, and edited on another device before the queued rename
	runs. The work already ahead of the rename (a read of the server's log) brings the edit in, and finds the file
	gone from its old path: that is a move this device hasn't sent yet, not a missing file to write back or a
	delete to send. The rename decides, and the edit lands in the renamed file.
*/

let world: World;
afterEach(() => world?.stop());

/** A network whose reads of the server's log can be held until released. */
function network() {
	const requests: string[] = [];
	let held: Promise<void> | null = null;
	let release = () => {};
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		requests.push(`${init?.method ?? 'GET'} ${url}`);
		if (held && url.includes('/changes?')) await held;
		return fetch(input, init);
	}) as typeof fetch;
	return {
		fetch: fetcher,
		reads: () => requests.filter((r) => r.includes('/changes?')).length,
		hold: () => {
			held = new Promise((resolve) => (release = resolve));
		},
		release: () => {
			held = null;
			release();
		}
	};
}

const conflicts = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict');

/**
 * Laptop and phone sharing `Notes/n.md`. The phone's queue is held on a read of the server's log that will bring the
 * laptop's edit (`one\nfrom the laptop\n`), and `move` runs on the phone behind it.
 */
async function moveBehindARemoteEdit(move: (phone: TestDevice) => Promise<void>) {
	world = new World();
	const laptop = await world.setup('Arthur');
	laptop.fs.put('Notes/n.md', 'one\n');
	await online(laptop);
	const net = network();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { fetch: net.fetch });
	await online(phone);
	await world.settle();
	const fileId = phone.engine.fileIdOf('Notes/n.md');
	expect(fileId).not.toBeNull();

	net.hold();
	const seen = net.reads();
	laptop.fs.put('Notes/n.md', 'one\nfrom the laptop\n');
	laptop.engine.fileChanged('Notes/n.md');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	await until(() => net.reads() > seen, 10_000);

	await move(phone);
	net.release();
	await phone.engine.idle();
	await world.settle();
	return { laptop, phone, fileId };
}

for (const [what, at, move] of [
	[
		'the note',
		'Notes/m.md',
		async (phone: TestDevice) => {
			await phone.fs.rename('Notes/n.md', 'Notes/m.md');
			phone.engine.fileRenamed('Notes/n.md', 'Notes/m.md');
		}
	],
	[
		'its folder',
		'Moved/n.md',
		async (phone: TestDevice) => {
			await phone.fs.rename('Notes/n.md', 'Moved/n.md');
			// Only the folder's event: what's inside moves with it.
			phone.engine.folderRenamed('Notes', 'Moved');
		}
	]
] as const) {
	test(`${what} renamed here behind a read bringing an edit from another device: one note at the new path, the edit in it`, async () => {
		const { laptop, phone, fileId } = await moveBehindARemoteEdit(move);
		for (const device of [phone, laptop]) {
			expect(device.fs.text('Notes/n.md')).toBeUndefined();
			expect(device.fs.text(at)).toBe('one\nfrom the laptop\n');
			expect(device.engine.fileIdOf(at)).toBe(fileId);
			expect(conflicts(device)).toEqual([]);
		}
	}, 60_000);
}
