import { afterEach, expect, test } from 'bun:test';
import { MemoryFs, MemoryStore, type EngineEvents, type SocketLike } from '@oxidian/sync-client';
import { offline, online, sentText, until, World, type TestDevice } from './harness';

/**
 * The engine agents' machines run is the one in everyone's Obsidian. What was changed in it for them changes nothing there: each
 * of these sequences ends as it did before agents. (Nothing here asks for what only agents have, so the file runs against an
 * engine from before them too.)
 */
let world: World;
afterEach(() => world.stop());

/** A device's network, which a test cuts: nothing gets through, and its socket closes. */
class Line {
	private readonly sockets = new Set<WebSocket>();
	private down = false;
	/** Tries made while it was down. */
	tries = 0;

	readonly fetch = ((url: string, init?: RequestInit) => {
		if (!this.down) return fetch(url, init);
		this.tries++;
		return Promise.reject(new TypeError('no network'));
	}) as typeof fetch;

	readonly socket = (url: string): SocketLike => {
		const ws = new WebSocket(url);
		this.sockets.add(ws);
		return ws as unknown as SocketLike;
	};

	cut(): void {
		this.down = true;
		for (const ws of this.sockets) ws.close();
		this.sockets.clear();
	}

	mend(): void {
		this.down = false;
	}
}

async function laptopWith(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	return laptop;
}

/** Another device: of the same person (`Ada`), or of someone else. */
async function another(laptop: TestDevice, person: string): Promise<TestDevice & { line: Line }> {
	const line = new Line();
	const mine = person === 'Ada';
	const device = await world.join(await laptop.engine.api.invite(mine ? 'device' : 'person'), person, `${person}'s phone`, mine ? undefined : person, { fetch: line.fetch, socket: line.socket });
	await online(device);
	await world.settle(2);
	return Object.assign(device, { line });
}

/** Its app is killed at this very moment: what is on its disk and in its store stays, and nothing more leaves it. Opened by `online`. */
async function killed(device: TestDevice & { line: Line }): Promise<TestDevice> {
	const fs = new MemoryFs();
	for (const [path, file] of device.fs.files) fs.files.set(path, { ...file });
	const store = new MemoryStore();
	for (const [key, value] of device.store.data) store.data.set(key, structuredClone(value));
	device.line.cut();
	await offline(device);
	const { keys } = (device.engine as unknown as { ports: { keys: never } }).ports;
	return world.joined(device.name, device.info, keys, { fs, store });
}

/** Types at the end of a note, open for a moment, and waits until `seen` has it, and its own disk and records. */
async function write(device: TestDevice, path: string, text: string, seen: TestDevice): Promise<void> {
	const agreed = `text:${device.engine.fileIdOf(path)}`;
	const live = (await device.engine.openNote(path))!;
	await until(() => live.level === 'edit');
	live.text.insert(live.text.length, text);
	live.close();
	await until(() => !!seen.fs.text(path)?.includes(text) && String(device.store.data.get(agreed)).includes(text));
	await Bun.sleep(20);
}

/**
 * `write`, the server having the edit and never having said so. (A device tells it at most every half minute how far its edits go:
 * after one that is told, this one isn't.)
 */
async function writeUnsaid(device: TestDevice, path: string, text: string, seen: TestDevice): Promise<void> {
	await write(device, 'b.md', 'first\n', seen);
	await device.engine.idle();
	await write(device, path, text, seen);
}

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const all: EngineEvents[K][] = [];
	d.engine.on(event, (value) => all.push(value));
	return all;
}

const onServer = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const keptAside = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/'));

async function deleteOn(device: TestDevice, path: string): Promise<void> {
	// (Up to date first: a delete of an older version than the vault's isn't taken.)
	await device.engine.syncNow();
	device.fs.files.delete(path);
	device.engine.fileDeleted(path);
	await device.engine.idle();
	await device.engine.syncNow();
	expect(await onServer(device)).not.toContain(path);
}

test('a note edited before the app was killed and deleted elsewhere since is deleted, everywhere', async () => {
	const laptop = await laptopWith({ 'a.md': 'one\n', 'b.md': 'b\n', 'c.md': 'c\n' });
	const phone = await another(laptop, 'Ada');
	await writeUnsaid(phone, 'a.md', 'from the phone\n', laptop);
	const again = await killed(phone);
	await deleteOn(laptop, 'a.md');

	await online(again);
	await world.settle(3);
	expect([again.fs.text('a.md'), laptop.fs.text('a.md')]).toEqual([undefined, undefined]);
	expect(await onServer(laptop)).toEqual(['b.md', 'c.md']);
	expect(keptAside(again)).toEqual([]);
});

test('a note edited just before the connection went and deleted elsewhere since is deleted, sent or not', async () => {
	for (const sent of [true, false]) {
		const laptop = await laptopWith({ 'a.md': 'one\n', 'b.md': 'b\n', 'c.md': 'c\n' });
		const phone = await another(laptop, 'Ada');
		if (sent) await writeUnsaid(phone, 'a.md', 'from the phone\n', laptop);
		phone.line.cut();
		if (!sent) {
			phone.fs.put('a.md', 'one\nfrom the phone\n');
			phone.engine.fileChanged('a.md');
			await phone.engine.idle();
		}
		await deleteOn(laptop, 'a.md');

		phone.line.mend();
		phone.engine.nudge();
		await world.settle(3);
		expect([sent, phone.fs.text('a.md'), laptop.fs.text('a.md')]).toEqual([sent, undefined, undefined]);
		expect(await onServer(laptop)).toEqual(['b.md', 'c.md']);
		expect(keptAside(phone)).toEqual([]);
		if (sent) await world.stop();
	}
});

test('a Private note edited and deleted elsewhere never comes back, and nobody it was kept from gets its text', async () => {
	const laptop = await laptopWith({ 'a.md': '---\nPrivate: true\n---\nthe zebra plan\n', 'b.md': 'b\n' });
	const basia = await another(laptop, 'Basia');
	const phone = await another(laptop, 'Ada');
	await writeUnsaid(phone, 'a.md', 'and its zebra end\n', laptop);
	const again = await killed(phone);
	await deleteOn(laptop, 'a.md');

	await online(again);
	await world.settle(4);
	expect(await onServer(laptop)).toEqual(['b.md']);
	expect(basia.fs.text('a.md')).toBeUndefined();
	expect(sentText(world, basia)).not.toContain('zebra');
});

test('a note made Private after someone’s edit of it had been sent leaves their device, and nothing says it was unsaved', async () => {
	for (const how of ['killed', 'cut off'] as const) {
		const laptop = await laptopWith({ 'a.md': 'one\n', 'b.md': 'b\n' });
		const basia = await another(laptop, 'Basia');
		await writeUnsaid(basia, 'a.md', 'from Basia\n', laptop);
		basia.line.cut();
		const again = how === 'killed' ? await killed(basia) : basia;
		laptop.fs.put('a.md', `---\nPrivate: true\n---\n${laptop.fs.text('a.md')}`);
		await laptop.engine.syncNow();

		const told = heard(again, 'unsaved');
		basia.line.mend();
		if (how === 'killed') await online(again);
		else again.engine.nudge();
		await world.settle(3);
		expect([how, again.fs.text('a.md')]).toEqual([how, undefined]);
		expect([how, keptAside(again), told]).toEqual([how, [], []]);
		if (how === 'killed') await world.stop();
	}
});

test('a note changed on the disk while it was deleted elsewhere is a new note, and so is a file', async () => {
	const laptop = await laptopWith({ 'a.md': 'one\n', 'a.txt': 'one', 'b.md': 'b\n', 'c.md': 'c\n' });
	const phone = await another(laptop, 'Ada');
	await offline(phone);
	phone.fs.put('a.md', 'one\nfrom the phone\n');
	phone.fs.put('a.txt', 'one, from the phone');
	await deleteOn(laptop, 'a.md');
	await deleteOn(laptop, 'a.txt');
	await online(phone);
	await world.settle(3);
	expect([laptop.fs.text('a.md'), laptop.fs.text('a.txt')]).toEqual(['one\nfrom the phone\n', 'one, from the phone']);
	expect(keptAside(phone)).toEqual([]);
});

test('a file moved and written to before sync looked is a file gone and a new one', async () => {
	const laptop = await laptopWith({ 'In/a.md': 'one\n', 'Out/b.md': 'b\n', 'c.md': 'c\n' });
	const was = laptop.engine.fileIdOf('In/a.md');
	await offline(laptop);
	await laptop.fs.rename('In/a.md', 'Out/a.md');
	laptop.fs.put('Out/a.md', 'one, and more\n');
	await online(laptop);
	await world.settle(2);
	expect(await onServer(laptop)).toEqual(['Out/a.md', 'Out/b.md', 'c.md']);
	expect(laptop.engine.fileIdOf('Out/a.md')).not.toBe(was);
});

test('a delete refused as read-only is said again at every pass, for a note', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n' });
	const basia = await another(laptop, 'Basia');
	await laptop.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Work")', who: 'everyone', level: 'read' }]);
	await world.settle(3);
	const refused = heard(basia, 'refused');
	basia.fs.files.delete('Work/a.md');
	for (let i = 0; i < 2; i++) await basia.engine.syncNow();
	expect(refused.map((r) => [r.path, r.code])).toEqual(Array(2).fill(['Work/a.md', 'forbidden']));
	expect(await onServer(laptop)).toContain('Work/a.md');
});

test('a note edited out of reach is tried once or twice by whoever waits for sync, not over and over, and goes once the network is back', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n', 'b.md': 'b\n' });
	const phone = await another(laptop, 'Ada');
	phone.line.cut();
	await until(() => !phone.engine.connected);
	for (const path of ['a.md', 'b.md']) {
		phone.fs.put(path, `${path}, edited\n`);
		phone.engine.fileChanged(path);
	}
	await phone.engine.idle();
	expect(phone.line.tries).toBeLessThan(20);
	phone.line.mend();
	phone.engine.nudge();
	await world.settle(2);
	expect([laptop.fs.text('a.md'), laptop.fs.text('b.md')]).toEqual(['a.md, edited\n', 'b.md, edited\n']);
});

test('started again without a socket, a device asks once about each note the server may lack, and sends none it has', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n', 'b.md': 'b\n' });
	const phone = await another(laptop, 'Ada');
	await writeUnsaid(phone, 'a.md', 'more\n', laptop);
	const store = (await killed(phone)).store;
	expect((await store.get<unknown[]>('edited-notes'))?.length).toBeGreaterThan(0);
	const asked: string[] = [];
	const net = ((url: string, init?: RequestInit) => (asked.push(`${init?.method ?? 'GET'} ${url}`), fetch(url, init))) as typeof fetch;
	const never = (_url: string): SocketLike => ({ binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null });
	const { keys } = (phone.engine as unknown as { ports: { keys: never } }).ports;
	const again = await world.joined('Ada', phone.info, keys, { fs: phone.fs, store, fetch: net, socket: never });
	await online(again);
	await again.engine.syncNow();
	const notes = () => asked.filter((what) => what.includes('/notes/')).map((what) => what.replace(/ .*\/notes\//, ' ').replace(/\?.*/, ''));
	const listed = (await laptop.engine.api.snapshot()).files.map((f) => `GET ${f.fileId}`).sort();
	expect(notes().sort()).toEqual(listed);
	await again.engine.syncNow();
	expect(notes()).toHaveLength(2);
});

test('a folder that becomes a Git repository counts as gone for the brake, which asks, and nothing of it is deleted', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n', ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Code/${i}.txt`, String(i)])) });
	const paused = heard(laptop, 'paused');
	laptop.fs.put('Code/.git/HEAD', 'ref: refs/heads/main\n');
	await laptop.engine.syncNow();
	expect(paused).toEqual([{ reason: 'delete-brake', deletes: 40 }]);
	expect(await onServer(laptop)).toHaveLength(41);
});
