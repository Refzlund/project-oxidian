import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { freshDocument } from '@oxidian/notes';
import { LIMITS, SyncError, toBase64 } from '@oxidian/protocol';
import { SyncEngine, type SocketLike } from '@oxidian/sync-client';
import { offline, online, randomBytes, sentText, until, World, type TestDevice } from './harness';

// Waits here are bounded by `LIMITS.holdMs / 2` (a file still on the long hold never makes it), past bun's 5 s.
setDefaultTimeout(30_000);

/**
 * The edges of a new file's hold (`Files.holdNew`, `Sharing.typed`, `Sharing.closed`), beside the main cases in
 * e2e-new-file-hold: what ends a new note's typing hold and what doesn't, what starts it again, how an older device's
 * files are held, and the device-side marks it depends on (made empty, the mark after a commit).
 *
 * The local server's clock runs in real time; `world.server.advance` jumps it.
 */
let world: World;
let arthur: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => arthur.engine.connected && phone.engine.connected && basia.engine.connected);
	await world.settle();
});
afterAll(() => world.stop());

/** Writes `path` on Arthur's laptop as Obsidian would. */
function arthurWrites(path: string, content: string | Uint8Array): void {
	arthur.fs.put(path, content);
	arthur.engine.fileChanged(path);
}

/** Makes `path` on Arthur's laptop as Obsidian's "New note" does: empty, its create event saying so. */
function arthurMakesEmpty(path: string): void {
	arthur.fs.put(path, '');
	arthur.engine.fileCreated(path, 0);
}

/** Lets every device sync with the server's clock held still: nothing held opens by time. */
async function syncStill(): Promise<void> {
	await world.settle(2, false);
}

const serverRow = (path: string) =>
	world.server.core(world.vault).files['sql'].all<{ file_id: string; hold_ms: number | null; wait_device: string | null }>(
		'SELECT file_id, hold_ms, wait_device FROM files WHERE path = ? AND deleted = 0',
		path
	)[0];

/** Arthur's laptop's socket, held: what it sends waits until `release` (as a slow network). */
function holdArthursSocket() {
	const conn = (arthur.engine as unknown as { conn: { send(d: string | Uint8Array): boolean } }).conn;
	const send = conn.send.bind(conn);
	const queued: (string | Uint8Array)[] = [];
	conn.send = (data) => {
		queued.push(data);
		return true;
	};
	return async () => {
		conn.send = send;
		for (const d of queued.splice(0)) send(d);
		await Bun.sleep(300);
	};
}

// ── What ends the typing hold, and what doesn't ──

test('letting a new note go while it stays on screen (Reading view, sync stopping) keeps its hold', async () => {
	arthurMakesEmpty('Edges/Reading.md');
	await syncStill();
	const live = (await arthur.engine.openNote('Edges/Reading.md'))!;
	live.text.insert(0, 'Typed, then Reading view\n');
	await Bun.sleep(300);
	live.release();
	await Bun.sleep(1500);
	await syncStill();
	expect(basia.fs.files.has('Edges/Reading.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('Typed, then Reading view');
	world.server.advance(LIMITS.holdMs + 1_000);
	await syncStill();
	expect(basia.fs.text('Edges/Reading.md')).toBe('Typed, then Reading view\n');
});

test('an editor letting go of a new note because its tab switched to another note keeps its hold', async () => {
	arthurMakesEmpty('Edges/Switched.md');
	await syncStill();
	const live = (await arthur.engine.openNote('Edges/Switched.md'))!;
	live.text.insert(0, 'followed a link away\n');
	await Bun.sleep(300);
	// The editor shows another note now: the live session ends, but the person hasn't left it (no `noteLeft`).
	live.close();
	await Bun.sleep(1500);
	await syncStill();
	expect(basia.fs.files.has('Edges/Switched.md')).toBe(false);
	// The tab closes: now they have.
	arthur.engine.noteLeft(live.fileId);
	await until(() => basia.fs.files.has('Edges/Switched.md'), LIMITS.holdMs / 2);
});

test("leaving a new note waits for its edits' catch-up over HTTP: held until that lands", async () => {
	arthurMakesEmpty('Edges/Catch-up.md');
	await syncStill();
	const live = (await arthur.engine.openNote('Edges/Catch-up.md'))!;
	live.text.insert(0, 'caught up late\n');
	await Bun.sleep(300);
	// A note just closed is caught up over HTTP once (`NoteDocs` end): that catch-up is held.
	const api = arthur.engine.api;
	const noteState = api.noteState;
	let landed = () => {};
	const held = new Promise<void>((resolve) => (landed = resolve));
	let asked = 0;
	api.noteState = async (key, sv) => {
		if (key.startsWith(live.fileId)) {
			asked++;
			await held;
		}
		return noteState(key, sv);
	};
	try {
		live.close();
		arthur.engine.noteLeft(live.fileId);
		await until(() => asked > 0, 5000);
		await Bun.sleep(1500);
		await basia.engine.syncNow();
		expect(basia.fs.files.has('Edges/Catch-up.md')).toBe(false);
	} finally {
		api.noteState = noteState;
		landed();
	}
	// It landed: now the person's leaving is said, and it's shared.
	await until(() => basia.fs.files.has('Edges/Catch-up.md'), LIMITS.holdMs / 2);
	expect(basia.fs.text('Edges/Catch-up.md')).toBe('caught up late\n');
});

test("closing a new note on one of the owner's devices while another still has it open keeps its hold", async () => {
	arthurMakesEmpty('Edges/Two devices.md');
	await syncStill();
	const here = (await arthur.engine.openNote('Edges/Two devices.md'))!;
	here.text.insert(0, 'still typing here\n');
	await Bun.sleep(300);
	await syncStill();
	const there = (await phone.engine.openNote('Edges/Two devices.md'))!;
	await Bun.sleep(300);
	there.close();
	phone.engine.noteLeft(there.fileId);
	await Bun.sleep(1500);
	await syncStill();
	expect(basia.fs.files.has('Edges/Two devices.md')).toBe(false);

	// The last one open closes: now it's shared.
	here.close();
	arthur.engine.noteLeft(here.fileId);
	await until(() => basia.fs.files.has('Edges/Two devices.md'), LIMITS.holdMs / 2);
	expect(basia.fs.text('Edges/Two devices.md')).toBe('still typing here\n');
});

test("an older device's close (with no `left`) keeps a new note's hold", async () => {
	arthurMakesEmpty('Edges/Older close.md');
	await syncStill();
	const conn = (arthur.engine as unknown as { conn: { send(d: string | Uint8Array): boolean } }).conn;
	const send = conn.send.bind(conn);
	// As a device from before `left` sends it.
	conn.send = (data) => send(typeof data === 'string' ? data.replace(',"left":true', '') : data);
	try {
		const live = (await arthur.engine.openNote('Edges/Older close.md'))!;
		live.text.insert(0, 'closed by an older build\n');
		await Bun.sleep(300);
		live.close();
		arthur.engine.noteLeft(live.fileId);
		await Bun.sleep(1500);
		await syncStill();
		expect(basia.fs.files.has('Edges/Older close.md')).toBe(false);
	} finally {
		conn.send = send;
	}
});

test("a close from another of the owner's devices never shares a new note still waiting for the edits ahead of it", async () => {
	const live = (await arthur.engine.openNote('Edges/Typing.md')) ?? null;
	if (!live) {
		arthurWrites('Edges/Typing.md', 'a note being typed in\n');
		await world.settle();
	}
	const typing = live ?? (await arthur.engine.openNote('Edges/Typing.md'))!;
	await Bun.sleep(300);
	const release = holdArthursSocket();
	try {
		// Typed into another note, its edit still on its way: the new note's commit is ahead of the server.
		typing.text.insert(0, 'more ');
		arthurMakesEmpty('Edges/Waiting.md');
		await until(() => !!serverRow('Edges/Waiting.md'), 5000);
		expect(serverRow('Edges/Waiting.md').wait_device).not.toBeNull();
		// The phone has it (the owner's devices get it at once), opens it and closes it.
		await phone.engine.syncNow();
		const there = (await phone.engine.openNote('Edges/Waiting.md'))!;
		await Bun.sleep(300);
		there.close();
		phone.engine.noteLeft(there.fileId);
		await Bun.sleep(1500);
		await phone.engine.syncNow();
		await basia.engine.syncNow();
		expect(basia.fs.files.has('Edges/Waiting.md')).toBe(false);
	} finally {
		await release();
	}
	typing.close();
	// Its edits in, the hold runs out as usual: it was held, not lost (nothing may have cleared its wait for good).
	await world.settle();
	expect(basia.fs.files.has('Edges/Waiting.md')).toBe(true);
});

// ── What starts it again ──

for (const [what, to] of [
	['renamed', 'Edges/Probe renamed.md'],
	['moved into a folder', 'Edges/Folder/Probe moved.md']
] as const) {
	test(`a new note ${what} during its hold: typing after still starts the hold again`, async () => {
		const from = `Edges/Probe to be ${what}.md`;
		await arthur.engine.api.setNoteHold(5_000);
		try {
			// The reviewer's probe: a 5 s hold, the rename at 3 s, typing at 6 s and 7 s; still held at 8.5 s.
			arthurMakesEmpty(from);
			await syncStill();
			world.server.advance(3_000);
			await arthur.fs.rename(from, to);
			arthur.engine.fileRenamed(from, to);
			await syncStill();
			world.server.advance(3_000);
			arthurWrites(to, `first words ${what}`);
			await syncStill();
			world.server.advance(1_000);
			arthurWrites(to, `first words ${what}, more`);
			await syncStill();
			world.server.advance(1_500);
			await syncStill();
			expect(basia.fs.files.has(to)).toBe(false);
			expect(sentText(world, basia)).not.toContain(`first words ${what}`);
			// 5 s after the last edit.
			world.server.advance(4_000);
			await syncStill();
			expect(basia.fs.text(to)).toBe(`first words ${what}, more`);
		} finally {
			await arthur.engine.api.setNoteHold(30_000);
		}
	});
}

// ── Older devices, and notes waiting for edits ahead ──

test("an older device's new files (no `markAfter`) keep the 30-second hold: a note made with its text, and an attachment", async () => {
	// As a device from before `markAfter`: commits that say nothing of how a note was made, nor of a mark to come.
	const [note] = await arthur.engine.api.commit([{ op: 'note', path: 'Edges/Older.md', update: toBase64(freshDocument('from an older build\n')), mtime: 1 }]);
	expect(note.ok).toBe(true);
	expect(serverRow('Edges/Older.md').hold_ms).toBe(LIMITS.holdMs);

	arthur.fs.put('Edges/Older.png', randomBytes(5_000, 81));
	const transfers = (arthur.engine as unknown as { ctx: { transfers: { upload(path: string): Promise<{ hash: string; size: number; chunks: never }> } } }).ctx.transfers;
	const up = await transfers.upload('Edges/Older.png');
	const [pic] = await arthur.engine.api.commit([{ op: 'put', path: 'Edges/Older.png', base: null, hash: up.hash, size: up.size, mtime: 1, chunks: up.chunks }]);
	expect(pic.ok).toBe(true);
	expect(serverRow('Edges/Older.png').hold_ms).toBe(LIMITS.holdMs);
});

test('a new note made with its text waits for the edits typed ahead of it before its short hold', async () => {
	arthurWrites('Edges/Ahead base.md', 'base\n');
	await world.settle();
	const typing = (await arthur.engine.openNote('Edges/Ahead base.md'))!;
	await Bun.sleep(300);
	const release = holdArthursSocket();
	try {
		typing.text.insert(0, 'typed ');
		arthurWrites('Edges/Ahead.md', 'pasted text\n');
		await until(() => !!serverRow('Edges/Ahead.md'), 5000);
		expect(serverRow('Edges/Ahead.md').wait_device).not.toBeNull();
		world.server.advance(5_000);
		await basia.engine.syncNow();
		expect(basia.fs.files.has('Edges/Ahead.md')).toBe(false);
	} finally {
		await release();
	}
	await until(() => basia.fs.files.has('Edges/Ahead.md'), LIMITS.holdMs / 2);
	typing.close();
	await world.settle();
});

test("a plugin's new code files, sent together, reach someone else in about a second (the mark after their commit)", async () => {
	arthur.fs.put('.obsidian/plugins/held-test/manifest.json', '{"id":"held-test","version":"1.0.0"}');
	arthur.fs.put('.obsidian/plugins/held-test/main.js', 'held test v1');
	await arthur.engine.syncNow();
	await until(() => basia.fs.files.has('.obsidian/plugins/held-test/main.js'), LIMITS.holdMs / 2);
	expect(basia.fs.text('.obsidian/plugins/held-test/main.js')).toBe('held test v1');
});

test('a mark after a commit that failed is sent again at the next chance, with no edit, and the attachment goes out', async () => {
	const tablet = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Tablet');
	await tablet.engine.stop();
	const keys = (tablet.engine as unknown as { ports: { keys: never } }).ports.keys;
	// No socket: marks go over HTTP.
	const blocked = () => new WebSocket('ws://127.0.0.1:1/blocked') as unknown as SocketLike;
	const engine = new SyncEngine({ fs: tablet.fs, store: tablet.store, keys, device: tablet.info, fetch, socket: blocked });
	await engine.start();
	await engine.syncNow();
	const api = engine.api;
	const commit = api.commit;
	const mark = api.mark;
	let failNext = false;
	api.commit = async (ops, marker) => {
		const results = await commit(ops, marker);
		if (ops.some((op) => op.op === 'put' && op.path === 'Edges/tablet.png')) failNext = true;
		return results;
	};
	api.mark = async (n) => {
		if (failNext) {
			failNext = false;
			throw new SyncError('network');
		}
		return mark(n);
	};
	try {
		tablet.fs.put('Edges/tablet.png', randomBytes(20_000, 71));
		engine.fileChanged('Edges/tablet.png');
		// The engine's wait for everything to be sent marks again once that failure is in (`NoteDocs.idle`, each round
		// of `SyncEngine.idle`): no edit made, the owed mark goes then.
		await engine.idle();
		// Premise: the mark after its commit did fail.
		expect(failNext).toBe(false);
		await engine.syncNow();
		expect(serverRow('Edges/tablet.png').wait_device).toBeNull();
		await until(() => basia.fs.files.has('Edges/tablet.png'), LIMITS.holdMs / 2);
	} finally {
		api.commit = commit;
		api.mark = mark;
		await engine.stop();
	}
});

test('a mark lost with a socket that died is sent again after the next welcome, and the attachment goes out', async () => {
	const conn = (arthur.engine as unknown as { conn: { send(d: string | Uint8Array): boolean; socket: { close(): void } | null } }).conn;
	const send = conn.send.bind(conn);
	const api = arthur.engine.api;
	const commit = api.commit;
	let dropNextMark = false;
	let dropped = 0;
	api.commit = async (ops, marker) => {
		const results = await commit(ops, marker);
		if (ops.some((op) => op.op === 'put' && op.path === 'Edges/lost mark.png')) dropNextMark = true;
		return results;
	};
	// The mark after its commit goes into a socket that dies before it's delivered.
	conn.send = (data) => {
		if (dropNextMark && typeof data === 'string' && data.startsWith('{"t":"mark"')) {
			dropNextMark = false;
			dropped++;
			return true;
		}
		return send(data);
	};
	try {
		arthurWrites('Edges/lost mark.png', randomBytes(20_000, 91));
		await arthur.engine.idle();
		await world.settle(1, false);
		// Premise: that mark was lost, and the picture waits for one.
		expect(dropped).toBe(1);
		expect(serverRow('Edges/lost mark.png').wait_device).not.toBeNull();

		conn.socket?.close();
		await until(() => !arthur.engine.connected, 5000);
		await until(() => arthur.engine.connected, 15_000);
		await until(() => serverRow('Edges/lost mark.png').wait_device === null, 5000);
		await until(() => basia.fs.files.has('Edges/lost mark.png'), LIMITS.holdMs / 2);
	} finally {
		api.commit = commit;
		conn.send = send;
	}
});

// ── The made-empty mark on the device ──

/** One more device of Arthur's whose network can be cut (`net.offline`), and engines on its disk and store. */
async function cuttableDevice() {
	const net = { offline: false };
	const cuttable = (async (input: string | URL | Request, init?: RequestInit) => {
		if (net.offline) throw new TypeError('fetch failed (offline)');
		return fetch(input, init);
	}) as typeof fetch;
	const d = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Desktop', undefined, { fetch: cuttable });
	await online(d);
	await d.engine.syncNow();
	const keys = (d.engine as unknown as { ports: { keys: never } }).ports.keys;
	/** A new engine on the same disk and store (Obsidian started again). */
	const restart = () => new SyncEngine({ fs: d.fs, store: d.store, keys, device: d.info, fetch: cuttable, socket: (url) => new WebSocket(url) as unknown as SocketLike });
	return { d, net, restart };
}

test('a note made empty offline, typed into, and Obsidian started again before it went up: still held while typed', async () => {
	const { d, net, restart } = await cuttableDevice();
	net.offline = true;
	d.fs.put('Edges/Offline.md', '');
	d.engine.fileCreated('Edges/Offline.md', 0);
	d.fs.put('Edges/Offline.md', 'typed offline');
	d.engine.fileChanged('Edges/Offline.md');
	await offline(d);
	net.offline = false;
	const again = restart();
	await again.start();
	await again.syncNow();
	expect(serverRow('Edges/Offline.md').hold_ms).toBe(LIMITS.holdMs);
	await again.stop();
});

test("a note made empty keeps its mark through its folder's rename before it went up", async () => {
	const { d, net } = await cuttableDevice();
	net.offline = true;
	d.fs.put('Edges/Inbox/Untitled.md', '');
	d.engine.fileCreated('Edges/Inbox/Untitled.md', 0);
	d.fs.put('Edges/Inbox/Untitled.md', 'typed in the inbox');
	d.engine.fileChanged('Edges/Inbox/Untitled.md');
	await d.fs.rename('Edges/Inbox/Untitled.md', 'Edges/Filed/Untitled.md');
	d.engine.folderRenamed('Edges/Inbox', 'Edges/Filed');
	net.offline = false;
	await d.engine.syncNow();
	expect(serverRow('Edges/Filed/Untitled.md').hold_ms).toBe(LIMITS.holdMs);
	await offline(d);
});

test('a note made empty and deleted before it went up leaves no mark on a note made later at its path', async () => {
	const { d, net } = await cuttableDevice();
	net.offline = true;
	d.fs.put('Edges/Again.md', '');
	d.engine.fileCreated('Edges/Again.md', 0);
	await d.fs.remove('Edges/Again.md', true);
	d.engine.fileDeleted('Edges/Again.md');
	// Made again, by Oxidian, with its text.
	d.fs.put('Edges/Again.md', 'made with its text');
	d.engine.fileCreated('Edges/Again.md', 18);
	net.offline = false;
	await d.engine.syncNow();
	expect(serverRow('Edges/Again.md').hold_ms).toBe(LIMITS.newFileHoldMs);
	await offline(d);
});
