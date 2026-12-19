import { afterAll, beforeAll, expect, test } from 'bun:test';
import { SyncEngine, type SocketLike } from '@oxidian/sync-client';
import { online, randomBytes, sentText, SMALL_CHUNKS, until, World, type TestDevice } from './harness';

/**
 * A picture pasted into an open note: the embed goes through the live editor, the file through an upload, and the
 * upload can arrive first. Each new file's commit carries the device's live-edit count, and the server holds the
 * file from others until it has that device's edits up to there; only then does its short hold
 * (`LIMITS.newFileHoldMs`) start. (The hold's other cases: e2e-new-file-hold.)
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** Arthur's socket, slowed down: what he sends waits here until released. */
let slow = false;
const queued: (string | Uint8Array)[] = [];
let send: (data: string | Uint8Array) => boolean;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => arthur.engine.connected && basia.engine.connected);
	const conn = (arthur.engine as unknown as { conn: { send(d: string | Uint8Array): boolean } }).conn;
	send = conn.send.bind(conn);
	conn.send = (data) => {
		if (!slow) return send(data);
		queued.push(data);
		return true;
	};
});
afterAll(() => world.stop());

async function release() {
	slow = false;
	for (const d of queued.splice(0)) send(d);
	await Bun.sleep(400);
}

test('a picture pasted into a private note never reaches Basia, even when its upload overtakes the embed', async () => {
	arthur.fs.put('Diary.md', '---\nPrivate: true\n---\nToday\n');
	await world.settle();
	const live = (await arthur.engine.openNote('Diary.md'))!;
	expect(live).not.toBeNull();

	slow = true;
	live.text.insert(live.text.length, '![[scan.png]]\n');
	arthur.fs.put('scan.png', randomBytes(20_000, 3));
	arthur.engine.fileChanged('scan.png');
	// Minutes pass on the server, well beyond any hold, while the embed is still on its way.
	await world.settle(6);
	expect(basia.fs.files.has('scan.png')).toBe(false);

	await release();
	await world.settle(4);
	expect(basia.fs.files.has('scan.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('scan.png');
	live.close();
	await world.settle();
});

test('a new picture nobody embeds is shared once the device has caught up, after the hold', async () => {
	slow = true;
	const live = (await arthur.engine.openNote('Diary.md'))!;
	live.text.insert(live.text.length, 'more\n');
	arthur.fs.put('Pics/public.png', randomBytes(20_000, 4));
	arthur.engine.fileChanged('Pics/public.png');
	await world.settle(4);
	expect(basia.fs.files.has('Pics/public.png')).toBe(false);

	await release();
	await world.settle(1, false);
	// Caught up, but its hold starts only now.
	expect(basia.fs.files.has('Pics/public.png')).toBe(false);
	await world.settle(3);
	expect(basia.fs.files.has('Pics/public.png')).toBe(true);
	live.close();
	await world.settle();
});

test('with nothing still on its way, a new file waits only for the mark after its commit, then its short hold', async () => {
	arthur.fs.put('Pics/later.png', randomBytes(20_000, 5));
	await world.settle(1, false);
	expect(basia.fs.files.has('Pics/later.png')).toBe(false);
	await world.settle(2);
	expect(basia.fs.files.has('Pics/later.png')).toBe(true);
});

test('someone invited while a file waits for its edits waits too', async () => {
	slow = true;
	const live = (await arthur.engine.openNote('Diary.md'))!;
	live.text.insert(live.text.length, 'invite\n');
	arthur.fs.put('Pics/waiting.png', randomBytes(20_000, 9));
	arthur.engine.fileChanged('Pics/waiting.png');
	await world.settle(4);
	const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(carl);
	await world.settle(4);
	expect(carl.fs.files.has('Pics/waiting.png')).toBe(false);
	expect(basia.fs.files.has('Pics/waiting.png')).toBe(false);
	await release();
	await world.settle(4);
	expect(carl.fs.files.has('Pics/waiting.png')).toBe(true);
	expect(basia.fs.files.has('Pics/waiting.png')).toBe(true);
	live.close();
	await world.settle();
});

test("a device whose socket never connects sends its mark over HTTP, so its new files aren't held forever", async () => {
	const tablet = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Tablet');
	await tablet.engine.stop();
	const keys = (tablet.engine as unknown as { ports: { keys: never } }).ports.keys;
	// A network that blocks WebSockets: every socket fails at once.
	const blocked = () => {
		const ws = new WebSocket('ws://127.0.0.1:1/blocked');
		return ws as unknown as SocketLike;
	};
	const engine = new SyncEngine({ fs: tablet.fs, store: tablet.store, keys, device: tablet.info, fetch, socket: blocked, chunking: SMALL_CHUNKS });
	await engine.start();
	await engine.syncNow();
	expect(engine.connected).toBe(false);
	// A note edited (counted for the marker), then a new picture.
	tablet.fs.put('Notes/from-tablet.md', 'tablet\n');
	await engine.syncNow();
	tablet.fs.put('Notes/from-tablet.md', 'tablet, edited\n');
	await engine.syncNow();
	tablet.fs.put('Pics/tablet.png', randomBytes(20_000, 10));
	await engine.syncNow();
	await Bun.sleep(300);
	await world.settle(3);
	expect(basia.fs.files.has('Pics/tablet.png')).toBe(true);
	await engine.stop();
});

test("the owner's Share now releases a file whose device never caught up (a lost phone)", async () => {
	slow = true;
	const live = (await arthur.engine.openNote('Diary.md'))!;
	live.text.insert(live.text.length, 'lost\n');
	arthur.fs.put('Pics/stuck.png', randomBytes(20_000, 6));
	arthur.engine.fileChanged('Pics/stuck.png');
	await world.settle(4);
	expect(basia.fs.files.has('Pics/stuck.png')).toBe(false);
	const fileId = (await arthur.engine.api.snapshot()).files.find((f) => f.path === 'Pics/stuck.png')!.fileId;
	// The owner's settings list it, with why: waiting for this device's edits; nothing embeds it yet.
	expect((await arthur.engine.api.heldFiles()).find((f) => f.path === 'Pics/stuck.png')).toEqual({
		fileId,
		path: 'Pics/stuck.png',
		reason: 'waiting',
		device: "Arthur's laptop",
		embedded: false
	});
	// Someone else's list never shows it (nor that it exists).
	expect((await basia.engine.api.heldFiles()).map((f) => f.path)).not.toContain('Pics/stuck.png');
	await arthur.engine.api.release(fileId);
	expect((await arthur.engine.api.heldFiles()).map((f) => f.path)).not.toContain('Pics/stuck.png');
	await world.settle(3);
	expect(basia.fs.files.has('Pics/stuck.png')).toBe(true);
	await release();
	live.close();
	await world.settle();
});

test('after a restart, an edit lost in the socket is sent again before the mark, and the count carries on', async () => {
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	await world.settle();
	const before = (arthur.engine as unknown as { notes: { marker: number } }).notes.marker;

	// Typed into the open note; the frame goes into a socket that dies with the app.
	const live = (await arthur.engine.openNote('Diary.md'))!;
	await until(() => (arthur.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(live.fileId));
	slow = true;
	live.text.insert(live.text.length, 'typed before the crash\n');
	queued.splice(0);
	arthur.online = false;
	await arthur.engine.stop();
	slow = false;

	// Obsidian starts again: a new engine on the same disk and offline store.
	const keys = (arthur.engine as unknown as { ports: { keys: never } }).ports.keys;
	const again = new SyncEngine({
		fs: arthur.fs,
		store: arthur.store,
		keys,
		device: arthur.info,
		fetch,
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		chunking: SMALL_CHUNKS
	});
	await again.start();
	await until(() => again.connected);
	await again.syncNow();
	await Bun.sleep(400);
	await phone.engine.syncNow();
	expect(phone.fs.text('Diary.md')).toContain('typed before the crash');
	const marker = (again as unknown as { notes: { marker: number } }).notes.marker;
	expect(marker).toBeGreaterThan(before);
	const row = world.server.core(world.vault).files['sql'].all<{ m: number }>('SELECT applied_mark AS m FROM devices WHERE device_id = ?', arthur.info.deviceId)[0];
	expect(row.m).toBe(marker);
	await again.stop();
});
