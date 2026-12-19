import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { encodeFrame, FRAME } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/*
	A read-only connection's awareness is passed on without what they'd have in hand (`IN_HAND_FIELDS`), and an
	update the server can't read to strip is DROPPED, never passed on as sent (`VaultCore.frame`). y-protocols'
	`applyAwarenessUpdate` reads its entries and ignores any bytes after them, so an update with a byte added is
	applied whole by every receiver: the drop is the only thing keeping a reader's draft from reaching a writer.
	(Mutant M54, `?? frame.payload`, passed every other test.) `e2e-read-only.test.ts` holds the rest.
*/

let world: World;
let arthur: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('person'), deviceName: "Basia's laptop", personName: 'Basia' }, keys);
	basia = await world.joined('Basia', info, keys);
	await online(basia);
	await until(() => world.devices.every((d) => d.engine.connected));
});

afterAll(() => world.stop());

/** Appends `n` as a variable-length unsigned integer (lib0's `writeVarUint`, which y-protocols' updates use). */
function varUint(out: number[], n: number): void {
	while (n > 0x7f) {
		out.push(0x80 | (n & 0x7f));
		n = Math.floor(n / 128);
	}
	out.push(n);
}

/** One client's state as y-protocols' `encodeAwarenessUpdate` writes it: a count of 1, the id, the clock, the JSON. */
function awarenessUpdate(clientId: number, clock: number, state: Record<string, unknown>): number[] {
	const out: number[] = [];
	varUint(out, 1);
	varUint(out, clientId);
	varUint(out, clock);
	const json = new TextEncoder().encode(JSON.stringify(state));
	varUint(out, json.length);
	out.push(...json);
	return out;
}

const fileIdOf = async (path: string) => (await arthur.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const isLive = (d: TestDevice, id: string) => (d.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id);
/** The socket a device's live notes go through: sends bytes as they are. */
const socketOf = (d: TestDevice) => (d.engine as unknown as { notes: { conn: { send(data: Uint8Array): boolean } } }).notes.conn;

describe('the awareness of someone who may only read', () => {
	test('an update with bytes after its entries is dropped, never passed on as sent (its draft would reach the writer)', async () => {
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Shared")', who: 'everyone', level: 'read' }]);
		arthur.fs.put('Shared/Board.md', 'board\n');
		await world.settle();
		const fileId = await fileIdOf('Shared/Board.md');
		const [a, b] = await Promise.all([arthur.engine.openNote('Shared/Board.md'), basia.engine.openNote('Shared/Board.md')]);
		try {
			await until(() => isLive(arthur, fileId) && isLive(basia, fileId));
			const draft = { kind: 'drawing', seq: 1, t: 0, at: 0, state: 'held', body: { g: 'create', put: [], gone: [] } };
			const send = (bytes: number[]) => socketOf(basia).send(encodeFrame({ type: FRAME.awareness, file: fileId, payload: new Uint8Array(bytes) }));
			const states = () => a!.awareness.getStates();
			// (Client ids no real awareness here has: theirs are random 32-bit numbers.)
			const [control, trailing, marker] = [4444, 4242, 4343];

			// Premise: the bytes built here are an update the writer applies, its draft stripped (a reader's).
			send(awarenessUpdate(control, 1, { user: { name: 'Basia', color: '#ff0000' }, draft }));
			await until(() => states().has(control), 3000);
			expect(states().get(control)).toEqual({ user: { name: 'Basia', color: '#ff0000' } });

			// The same with one byte after it, then a plain update behind it on the same socket.
			send([...awarenessUpdate(trailing, 1, { user: { name: 'Basia', color: '#ff0000' }, draft }), 0]);
			send(awarenessUpdate(marker, 1, { tag: 'after' }));
			await until(() => states().has(marker), 3000);
			// The socket keeps order, so the one sent before the marker would be here by now: it was dropped.
			expect(states().has(trailing)).toBe(false);
		} finally {
			a!.release();
			b!.release();
			await arthur.engine.api.setRules([]);
			await world.settle();
		}
	});
});
