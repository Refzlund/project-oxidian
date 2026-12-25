import { expect } from 'bun:test';
import type { SocketLike } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf } from './kill-at-every-step';

/** Arthur's laptop without a connection, while his phone and Basia go on: what the tests of files deleted meanwhile share. */

/** The vault of the test that runs. */
export let world: World;
export const HERS = 'written offline';

/** A device's network, which a test cuts: nothing gets through, and its socket closes. `answer` may answer a request in the server's place. */
export function line() {
	const sockets = new Set<WebSocket>();
	const net = { down: false, answer: null as ((url: URL, init?: RequestInit) => Promise<Response | null>) | null };
	return Object.assign(net, {
		ports: {
			fetch: (async (url: string, init?: RequestInit) => {
				if (net.down) throw new TypeError('no network');
				return (await net.answer?.(new URL(url), init)) ?? fetch(url, init);
			}) as typeof fetch,
			socket: (url: string): SocketLike => {
				const ws = new WebSocket(url);
				sockets.add(ws);
				return ws as unknown as SocketLike;
			}
		},
		cut() {
			net.down = true;
			for (const ws of sockets) ws.close();
			sockets.clear();
		},
		/** Nothing gets through any more, and nobody notices: what goes into the socket goes nowhere. */
		dies() {
			net.down = true;
			for (const ws of sockets) ws.send = () => {};
		}
	});
}

export interface Vault {
	laptop: TestDevice;
	phone: TestDevice;
	basia: TestDevice;
	net: ReturnType<typeof line>;
	/** What Arthur is told on the laptop of files that stay or go. */
	said: string[];
}

/** Arthur's laptop and phone, and Basia, with `files` on all of them. */
export async function vaultWith(files: Record<string, string>, made = (own: World) => void (world = own)): Promise<Vault> {
	const world = new World();
	made(world);
	const net = line();
	const laptop = await world.setup('Arthur', net.ports);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	for (const [path, text] of Object.entries({ ...files, 'Rest.md': 'rest\n' })) laptop.fs.put(path, text);
	await world.settle();
	for (const d of [phone, basia]) expect(d.fs.files.has('Rest.md')).toBe(true);
	const said: string[] = [];
	hears(laptop, said);
	return { laptop, phone, basia, net, said };
}

export function hears(d: Pick<TestDevice, 'engine'>, said: string[]): void {
	d.engine.on('stays', ({ path }) => said.push(`stays ${path}`));
	d.engine.on('file-removed', ({ path, reason }) => said.push(`${reason} ${path}`));
	d.engine.on('unsaved', ({ path, copy, deleted }) => said.push(`${deleted ? 'deleted, ' : ''}${path} is in ${copy}`));
}

/**
 * From now on the laptop's server is one from before `CommitOp.was`: it doesn't read that word, says of a deleted note only that it isn't
 * there, and nothing of the word when asked.
 * @param isAsked - whether it knows the question (`files/closed`) at all
 */
export function olderServer({ laptop, net }: Vault, isAsked = true): void {
	const notFound = () => Response.json({ error: 'not-found' }, { status: 404 });
	net.answer = async (url, init) => {
		if (init?.method !== 'POST') return null;
		if (url.pathname.endsWith('/files/closed')) return isAsked ? Response.json({ closed: [] }) : notFound();
		if (url.pathname.endsWith('/commit')) {
			const body = JSON.parse(init.body as string) as { ops: { was?: string }[] };
			for (const op of body.ops) delete op.was;
			return fetch(url, { ...init, body: JSON.stringify(body) });
		}
		const [, note] = /\/notes\/([^/]+)$/.exec(url.pathname) ?? [];
		if (!note || note === 'heads' || note === 'texts') return null;
		return (await laptop.engine.api.file(note)).deleted ? notFound() : null;
	};
}

/** The laptop's Obsidian is closed, and another is there on what is on its disk, not started yet. */
export async function newObsidian(vault: Vault): Promise<TestDevice> {
	const { info, keys } = pairingOf(vault.laptop);
	const { fs, store } = vault.laptop;
	await vault.laptop.engine.stop();
	vault.laptop = await World.of(vault.laptop).joined('Arthur', info, keys, { ...vault.net.ports, fs, store });
	hears(vault.laptop, vault.said);
	return vault.laptop;
}

/** The laptop's connection goes, and it knows. */
export async function leaves({ laptop, net }: Vault): Promise<void> {
	laptop.online = false;
	net.cut();
	await until(() => !laptop.engine.connected, 20_000);
}

/** And comes back, with Obsidian open all the while or started again. */
export async function comesBack(vault: Vault, how: 'connected again' | 'started again'): Promise<void> {
	const laptop = how === 'started again' ? await newObsidian(vault) : vault.laptop;
	// (What was deleted elsewhere has gone up by then.)
	for (const d of [vault.phone, vault.basia]) await d.engine.idle();
	vault.net.down = false;
	laptop.online = true;
	if (how === 'started again') await laptop.engine.start();
	else laptop.engine.nudge();
	await until(() => laptop.engine.connected, 20_000);
	await world.settle(5);
}

export function deletes(d: TestDevice, ...paths: string[]): void {
	for (const path of paths) d.fs.files.delete(path);
	for (const path of paths) d.engine.fileDeleted(path);
}

export function saves(d: TestDevice, path: string, text: string): void {
	d.fs.put(path, text);
	d.engine.fileChanged(path);
}

/** A tab with the note open, which lets go of it as Obsidian's does. */
export async function tab(d: TestDevice, path: string) {
	const note = (await d.engine.openNote(path))!;
	const at = { saved: d.fs.text(path)!, note };
	note.onClosed(() => note.release(at.saved));
	await until(() => !!note.answered);
	return {
		/** Has the note read `text`, as typed: only what differs is taken out and put in. */
		type(text: string): void {
			const now = note.text.toString();
			let from = 0;
			while (from < Math.min(now.length, text.length) && now[from] === text[from]) from++;
			let end = 0;
			while (end < Math.min(now.length, text.length) - from && now.at(-1 - end) === text.at(-1 - end)) end++;
			note.text.delete(from, now.length - end - from);
			note.text.insert(from, text.slice(from, text.length - end));
			expect(note.text.toString()).toBe(text);
		},
		save(): void {
			at.saved = note.text.toString();
			saves(d, path, at.saved);
		},
		close: () => note.close(() => at.saved),
		note
	};
}

/** What a device's disk and store hold as Obsidian ends now, whatever is open: all that was typed is kept, if not in the file. */
export async function endsNow(d: TestDevice): Promise<ReturnType<typeof stateOf>> {
	await d.engine.idle();
	await (d.engine as unknown as { notes: { saved(): Promise<void> } }).notes.saved();
	return stateOf(d);
}

/** Obsidian is started on that, with no tab in front, and has done all there is to do. */
export async function startedOn(state: ReturnType<typeof stateOf>, d: TestDevice) {
	const run = startFrom(state, pairingOf(d));
	const said: string[] = [];
	hears(run, said);
	await run.done();
	for (let i = 0; i < 3; i++) await run.engine.syncNow();
	await run.engine.stop();
	await world.settle(2);
	return { fs: run.fs, said };
}

export const all = ({ laptop, phone, basia }: Vault, path: string) => [laptop, phone, basia].map((d) => d.fs.text(path));
export const told = (d: TestDevice, type: string) => d.events.filter((e) => e.type === type).map((e) => (e.value as { path: string }).path);
