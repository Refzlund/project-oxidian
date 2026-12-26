import { expect } from 'bun:test';
import type { SocketLike } from '@oxidian/sync-client';
import { offline, online, sentText, World, type TestDevice } from './harness';

/** A vault of two people, one of them with two devices, on whose laptop things get other names. For the tests of moves that nothing told of. */
export let world: World;
/** Her laptop, on which things get other names. */
export let pc: TestDevice;
/** Another device of hers. */
export let phone: TestDevice;
/** Somebody else in the vault. */
export let ben: TestDevice;

/** How often she was told on her laptop that something new waits for her, or was marked. */
export let told = 0;

export async function start(files: Record<string, string>): Promise<void> {
	world = new World(undefined, true);
	isCut = false;
	const sockets: WebSocket[] = [];
	const net = (async (...asked: Parameters<typeof fetch>) => {
		if (isCut) throw new TypeError('fetch failed');
		return fetch(...asked);
	}) as typeof fetch;
	const socket = (url: string) => {
		if (isCut) throw new Error('no network');
		sockets.push(new WebSocket(url));
		return sockets.at(-1) as unknown as SocketLike;
	};
	hangUp = () => sockets.forEach((open) => open.close());
	pc = await world.setup('Anna', { fetch: net, socket });
	told = 0;
	pc.engine.on('waits-to-be-shared', () => void told++);
	await online(pc);
	phone = await world.join(await pc.engine.api.invite('device'), 'Anna', "Anna's phone");
	await online(phone);
	ben = await world.join(await pc.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	put(files);
	await world.settle();
}
/** After each test: `afterEach(stop)`. */
export const stop = () => world.stop();

let isCut = false;
let hangUp = () => {};
/** Her laptop's network goes, with Oxidian running. What is returned brings it back, and syncs. */
export async function cut(): Promise<() => Promise<void>> {
	isCut = true;
	hangUp();
	pc.online = false;
	await Bun.sleep(50);
	return async () => {
		isCut = false;
		pc.online = true;
		await world.settle(6);
		await Bun.sleep(300);
		await world.settle(3);
	};
}

let clock = 1_700_000_000_000;
/** A time later than any so far. */
export const later = () => (clock += 1_000);
/** Writes files, each with a time of its own, as on a disk. */
export function put(files: Record<string, string>, device = pc): void {
	for (const [path, text] of Object.entries(files)) {
		device.fs.put(path, text);
		device.fs.files.get(path)!.mtime = later();
	}
}
export const texts = (d: TestDevice): Record<string, string> => Object.fromEntries([...d.fs.files.keys()].filter((path) => !path.startsWith('.')).sort().map((path) => [path, d.fs.text(path)!]));
export const at = (d: TestDevice) => Object.keys(texts(d));
/** The server's files by id. */
export const ids = async (device = pc) => new Map((await device.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => [f.fileId, f.path]));
export const marks = async () => (await phone.engine.api.pathSettings()).filter((s) => s.kind === 'folder').map((s) => s.target).sort();
export const held = async () => Object.fromEntries((await phone.engine.api.heldFiles()).map((f) => [f.path, f.reason]));
export const hide = (folder: string) => pc.engine.api.setPathSetting('folder', folder, 'hidden');
export const hideFile = async (path: string) => pc.engine.api.setPathSetting('file', [...(await ids())].find(([, p]) => p === path)![0], 'hidden');
/** What is listed as waiting for her, or as marked by itself. */
export async function listed() {
	const { files, folders } = await phone.engine.api.held();
	return { files: files.map((f) => f.path), folders };
}

/** Another program renames a folder: size, time and contents stay. */
export function rename(from: string, to: string, device = pc): void {
	for (const [path, file] of [...device.fs.files]) {
		if (!path.startsWith(`${from}/`)) continue;
		device.fs.files.delete(path);
		device.fs.files.set(to + path.slice(from.length), file);
	}
}
export function move(from: string, to: string, device = pc): void {
	const file = device.fs.files.get(from)!;
	device.fs.files.delete(from);
	device.fs.files.set(to, file);
}

/** Another program tells of what it did as of files made and files gone, one kind first. */
export async function tell(gone: readonly string[], made: readonly string[], first: 'gone' | 'made', device = pc): Promise<void> {
	const all = { gone: () => gone.forEach((path) => device.engine.fileDeleted(path)), made: () => made.forEach((path) => device.engine.fileCreated(path, device.fs.files.get(path)!.bytes.length)) };
	all[first]();
	all[first === 'gone' ? 'made' : 'gone']();
	await device.engine.idle().catch(() => {});
	await world.settle();
}

/** How much the server had told Ben before the names changed. */
let toldBefore = 0;
export const fromHere = () => void (toldBefore = sentText(world, ben).length);
export const toldBen = () => sentText(world, ben).slice(toldBefore);

/** What happens while her laptop's Oxidian is closed; then it starts again. */
export async function closed(change: () => void | Promise<void>): Promise<void> {
	fromHere();
	await offline(pc);
	await change();
	await online(pc);
	await world.settle();
}

export const DIARY = { 'Diary/1.md': 'plum on Monday\n', 'Diary/2.csv': 'plum;anvil\n', 'Diary/2024/3.md': 'plum of last year\n', 'Diary/2024/4.png': 'PNG plum' } as const;
export const OPEN = { 'Open/a.md': 'for all\n', 'Open/b.csv': 'for;all\n' } as const;
export const under = (files: Record<string, string>, from: string, to: string) => Object.fromEntries(Object.entries(files).map(([path, text]) => [path.startsWith(`${from}/`) ? to + path.slice(from.length) : path, text]));

/**
 * Everybody has what they should, no file is another one, and nothing was asked.
 * @param onPhone - what the phone has, where its disk keeps the letters of a folder that was only spelled anew
 */
export async function same(before: Map<string, string>, expected: Record<string, string>, forBen: readonly string[], onPhone = expected): Promise<void> {
	expect(texts(pc)).toEqual(expected);
	expect(texts(phone)).toEqual(onPhone);
	expect(at(ben)).toEqual([...forBen].sort());
	// Nor was he told anything of the others, neither what is in them nor what they are called.
	const told = toldBen();
	const names = new Set(before.values());
	for (const [path, text] of Object.entries(expected)) {
		if (forBen.includes(path)) continue;
		expect(told).not.toContain(text.trim());
		// (Where another file was that he sees, he knows the name.)
		if (!names.has(path)) expect(told).not.toContain(path);
	}
	const now = await ids();
	expect([...now.keys()].sort()).toEqual([...before.keys()].sort());
	expect(pc.events.filter((e) => e.type === 'paused' || e.type === 'conflict')).toEqual([]);
}

