import { claimInvite, generateKeys, keysFrom, MemoryFs, MemoryStore, sameStat, SyncEngine, type DeviceInfo, type Keys, type LocalStore, type SocketLike, type VaultFs } from '@oxidian/sync-client';
import { offline, online, randomBytes, SMALL_CHUNKS, until, World, type TestDevice } from './harness';
import { canvas } from './saved-meanwhile';

/*
	──────────────────────────────
	  Obsidian closed at every step
	──────────────────────────────
	A phone ends Obsidian at any moment. Here a device does one thing (`act`: free a file's space, open a stand-in) over
	a vault and a store that stop dead right after one of its changes: what comes after never happens and never answers,
	as an app that ends leaves its disk. Then the device starts again on what is left.

	→ GOTCHA: the moment is named by the change it follows, never by how many came before: two runs may make the same
	  changes in another order.
*/

/** What the plugin names a file still being written, after its own name, until it's in place. */
export const UNFINISHED = '.oxidian-part';

/** A device's pairing, to start it again. */
export interface Pairing {
	info: DeviceInfo;
	keys: Keys;
}

/** What a device's disk and store hold at one moment. */
export interface DeviceState {
	files: Map<string, { bytes: Uint8Array; mtime: number }>;
	data: Map<string, unknown>;
}

/** A copy of what a device holds now. */
export const stateOf = (d: Pick<TestDevice, 'fs' | 'store'>): DeviceState => ({ files: new Map(d.fs.files), data: structuredClone(d.store.data) });

/** The change the app ends right after: `what` as `Power.steps` has it, the `nth` time it's made. */
export interface Moment {
	what: string;
	nth?: number;
}

/** Counts a device's changes once armed, and stops it dead right after one of them. */
export class Power {
	/** The changes made since `arm`, in order: `<what> <path or key>`. */
	readonly steps: string[] = [];
	/** The app is gone: a change was asked for after the last one it makes. */
	cut = false;
	private armed = false;
	private last = false;
	private end: Moment | null | undefined;

	/** @param end - the change it ends after; null: before any; undefined: never */
	arm(end?: Moment | null): void {
		this.armed = true;
		this.end = end;
		this.last = end === null;
	}

	/** One change: resolves when it may happen; once the app has ended it never does. */
	step(what: string): Promise<void> {
		if (!this.armed) return Promise.resolve();
		if (this.last) {
			this.cut = true;
			return new Promise(() => {});
		}
		this.steps.push(what);
		this.last = what === this.end?.what && this.steps.filter((s) => s === what).length === (this.end.nth ?? 1);
		return Promise.resolve();
	}

	/** `kept`, each of its writes a step. */
	store(kept: MemoryStore): MemoryStore {
		const store: LocalStore = kept;
		const { set, delete: remove } = store;
		store.set = async (key, value, sure) => {
			// As the caller has it now: a caller may go on changing it.
			const copy = structuredClone(value);
			// A mark (`TreeRecord.swap`) is there to outlive the app, and the power: it must be on the disk before the file is
			// touched. (Every way to write one fails here if it doesn't ask for that.)
			if (key.startsWith('tree:') && (copy as { swap?: unknown }).swap && !sure) throw new Error(`A mark not written through to the disk: ${key}`);
			await this.step(`store ${key}`);
			await set.call(store, key, copy, sure);
		};
		store.delete = async (key) => {
			await this.step(`unstore ${key}`);
			await remove.call(store, key);
		};
		return kept;
	}
}

/** A device started from a state, over its own copy of it. */
export interface Run {
	fs: MemoryFs;
	store: MemoryStore;
	engine: SyncEngine;
	power: Power;
	/** What it reported, but for its status and the files it changed. */
	events: { type: string; value: unknown }[];
	/** Chunks it asked the server for. */
	chunks: number;
	/** Set by a test: no request reaches the server. */
	offline: boolean;
	/** Connected, with its first pass done. Never, when the app ended before that. */
	ready: Promise<void>;
	/** Takes its connection away: no request and no message reaches the server any more. */
	unplug(): void;
	/** Ends it as the phone does: no goodbye, only its socket closed so the server lets go of it. */
	end(): void;
}

/**
 * Makes a device's vault over the disk, each change it makes there told to `power`.
 * @param engine - the device's own, to tell of what changed as Obsidian does
 */
export type MakeVault = (disk: MemoryFs, power: Power, engine: () => SyncEngine) => VaultFs;

/**
 * @description The vault of a device by the steps the plugin's takes in Obsidian: a file that arrives is written beside its
 *   place, the old one removed, the new one renamed; a text is emptied, then filled. (The plugin's own tests put its
 *   `ObsidianVaultFs` here.)
 */
export const steppedVault: MakeVault = (disk, power) => {
	/** A text in place of what the file holds. */
	const fill = async (path: string, text: string) => {
		await power.step(`empty ${path}`);
		disk.put(path, '');
		await power.step(`fill ${path}`);
		disk.put(path, text);
	};
	return Object.assign(Object.create(disk) as MemoryFs, {
		async write(path: string, pieces: AsyncIterable<Uint8Array>, where: () => Promise<{ path: string; over: { size: number; mtime: number } | null } | null> = async () => ({ path, over: await disk.stat(path) })) {
			await power.step(`write ${path}${UNFINISHED}`);
			await disk.write(path + UNFINISHED, pieces);
			for (let i = 0; i < 6; i++) {
				const to = await where();
				if (!to) break;
				if (!sameStat(await disk.stat(to.path), to.over)) continue;
				if (to.over) {
					await power.step(`remove ${to.path}`);
					await disk.remove(to.path, false);
				}
				await power.step(`rename ${to.path}`);
				await disk.rename(path + UNFINISHED, to.path);
				return to.path;
			}
			await disk.remove(path + UNFINISHED, false);
			return null;
		},
		writeText: fill,
		async replaceText(path: string, expected: string | null, text: string) {
			if ((disk.text(path) ?? null) !== expected) return false;
			await fill(path, text);
			return true;
		},
		async rename(from: string, to: string) {
			await power.step(`move ${from}`);
			await disk.rename(from, to);
		},
		async list() {
			return (await disk.list()).filter((e) => !e.path.endsWith(UNFINISHED));
		},
		async remove(path: string, trash: boolean) {
			await power.step(`remove ${path}`);
			await disk.remove(path, trash);
		}
	});
};

/**
 * @description A vault in which another program has the file at `path` open, on a Windows disk that removes files the old
 *   way: removed, the file is still listed, can't be read, and holds its name until that program lets go of it.
 * @param held - whether it has it open from the start
 * @returns the vault, and the program: `hold`, it opens the file, `letGo`, it closes it
 */
export function heldOpen(path: string, held = true): { vault: MakeVault; hold: () => void; letGo: () => void } {
	let going = false;
	let disk: MemoryFs;
	const refuse = () => {
		if (going) throw new Error('EPERM');
	};
	return {
		vault: (files, power, engine) => {
			disk = files;
			const { remove, rename, read, readText } = Object.getPrototypeOf(files) as MemoryFs;
			const at = (p: string) => p === path && held;
			Object.assign(files, {
				async remove(p: string, trash: boolean) {
					if (!at(p)) return remove.call(files, p, trash);
					refuse();
					going = true;
				},
				async rename(from: string, to: string) {
					if (at(from) || at(to)) refuse();
					return rename.call(files, from, to);
				},
				read(p: string) {
					if (at(p)) refuse();
					return read.call(files, p);
				},
				async readText(p: string) {
					if (at(p)) refuse();
					return readText.call(files, p);
				}
			});
			return steppedVault(files, power, engine);
		},
		hold: () => (held = true),
		letGo: () => {
			held = false;
			if (going) disk.files.delete(path);
		}
	};
}

/**
 * @description Starts a paired device on a copy of `from` (see `Run.ready`).
 */
export function startFrom(from: DeviceState, pairing: Pairing, vault: MakeVault = steppedVault): Run {
	const fs = new MemoryFs();
	for (const [path, file] of from.files) fs.files.set(path, file);
	const power = new Power();
	const store = new MemoryStore();
	for (const [key, value] of structuredClone(from.data)) store.data.set(key, value);
	const events: Run['events'] = [];
	const run = { fs, store, power, events, chunks: 0, offline: false } as Run;
	const engine: SyncEngine = new SyncEngine({
		fs: vault(fs, power, () => engine),
		store: power.store(store),
		keys: pairing.keys,
		device: pairing.info,
		fetch: async (url, init) => {
			if (run.offline) throw new Error('offline');
			if ((init?.method ?? 'GET') === 'GET' && url.includes('/chunks/')) run.chunks++;
			return fetch(url, init);
		},
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		chunking: SMALL_CHUNKS,
		liveBatchMs: 0
	});
	for (const type of ['conflict', 'conflict-cap', 'paused', 'refused', 'error', 'unsaved', 'folder-reset'] as const) engine.on(type, (value) => events.push({ type, value }));
	run.engine = engine;
	const inside = engine as unknown as { started: boolean; conn: { stop(): void }; cancelPoll(): void };
	run.unplug = () => {
		run.offline = true;
		inside.conn.stop();
	};
	run.end = () => {
		inside.started = false;
		inside.cancelPoll();
		inside.conn.stop();
	};
	run.ready = (async () => {
		await engine.start();
		await until(() => engine.connected || power.cut, 10_000);
		await engine.syncNow();
	})();
	return run;
}

/**
 * @description Has a device do `act` until the app ends at `moment`.
 * @param act - none: it starts, and takes in what happened since `from`
 * @returns what it leaves, to start it again from
 * @throws when it never comes to that moment
 */
export async function closedAt(from: DeviceState, pairing: Pairing, act: ((run: Run) => Promise<unknown>) | null, moment: Moment | null, vault?: MakeVault): Promise<DeviceState> {
	const run = await runTo(from, pairing, act, moment, vault);
	if (!run.power.cut) throw new Error(`Never came to ${JSON.stringify(moment)}, only ${run.power.steps.join(', ')}`);
	return stateOf(run);
}

/** Has a device do `act` (none: start) until it's done, or until the app ends at `moment` (undefined: never). */
async function runTo(from: DeviceState, pairing: Pairing, act: ((run: Run) => Promise<unknown>) | null, moment?: Moment | null, vault?: MakeVault): Promise<Run> {
	const run = startFrom(from, pairing, vault);
	if (act) await run.ready;
	run.power.arm(moment);
	let done = false;
	void run.ready.then(async () => {
		await act?.(run);
		await run.engine.idle();
		done = true;
	});
	await until(() => run.power.cut || done, 20_000);
	run.end();
	return run;
}

/** The moments a run's changes make: before any, and after each. */
export const momentsOf = (steps: string[]): (Moment | null)[] => [null, ...steps.map((what, i) => ({ what, nth: steps.slice(0, i + 1).filter((s) => s === what).length }))];

/*
	──────────────────────────────
	      A folder on demand
	──────────────────────────────
	Two people with the files of `Library`, which Basia keeps on demand.
*/

export const HEAD = '---\ntitle: Dune\nrating: 5\n---\n';
/** One file of each kind: a picture, a canvas, other text, a note with properties and one without. */
export const LIBRARY = {
	'Library/plan.png': randomBytes(100_000, 1),
	'Library/board.canvas': canvas({ a: 'one', b: 'two' }),
	'Library/list.txt': 'milk\neggs\n',
	'Library/Dune.md': HEAD + 'A long review of the book.\n',
	'Library/Plain.md': 'just text\n'
} as const;
export type Files = Record<string, string | Uint8Array>;
/** What stands in for a file on demand: a note's properties, or nothing. */
export const standInFor = (path: string, files: Files = LIBRARY) => (path.endsWith('.md') ? (/^---\n[\s\S]*?\n---\n/.exec(files[path] as string)?.[0] ?? '') : '');
/** A file's content as text, a picture's as its size and first bytes, so a fault can be read. */
export const shown = (content: string | Uint8Array | undefined) => (content === undefined ? 'gone' : typeof content === 'string' ? content : content.length > 1000 ? `${content.length} bytes, ${content.slice(0, 4)}` : new TextDecoder().decode(content));

/** Two people, and Basia's device as it is when Obsidian is closed. */
export interface OnDemand {
	world: World;
	arthur: TestDevice;
	pairing: Pairing;
	/** Every file of `Library` whole on Basia's disk. */
	whole: DeviceState;
	/** Every one a stand-in. */
	freed: DeviceState;
}

/** @param device - Arthur's own second device stands in for Basia's: what only an owner may do (restoring a version) */
export async function onDemand(files: Files = LIBRARY, device = false): Promise<OnDemand> {
	const world = new World();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite(device ? 'device' : 'person'), deviceName: "Basia's phone", personName: device ? undefined : 'Basia' }, keys);
	const basia = await world.joined('Basia', info, keys);
	await online(basia);
	for (const [path, content] of Object.entries(files)) arthur.fs.put(path, content);
	// (Enough other files that one gone isn't held back as most of the vault.)
	for (let i = 0; i < 12; i++) arthur.fs.put(`Notes/${i}.md`, `Note ${i}\n`);
	await world.settle();
	await basia.engine.setDeviceMode('Library', 'demand');
	await world.settle(2);
	const whole = stateOf(basia);
	await basia.engine.evictIdle(0);
	await world.settle(2);
	const freed = stateOf(basia);
	await offline(basia);
	world.devices.splice(world.devices.indexOf(basia), 1);
	return { world, arthur, pairing: { info, keys }, whole, freed };
}

/** Lets Basia's device and Arthur's catch up with each other. */
export async function settle({ world, arthur }: Pick<OnDemand, 'world' | 'arthur'>, basia: Run, rounds = 3): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await basia.engine.syncNow();
		await arthur.engine.syncNow();
		world.server.advance(31_000);
		await Bun.sleep(5);
	}
}

/**
 * @description What is wrong once Basia's device, started again, and Arthur's have caught up: each file must be whole on
 *   Arthur's, and whole or its stand-in on hers; and nothing beside them.
 */
export function wrongIn({ arthur }: Pick<OnDemand, 'arthur'>, basia: Run, files: Files = LIBRARY): string[] {
	const wrong: string[] = [];
	const same = (is: Uint8Array | undefined, should: string | Uint8Array) => is !== undefined && Buffer.from(is).equals(Buffer.from(should as string));
	for (const [path, content] of Object.entries(files)) {
		const [his, hers] = [arthur.fs, basia.fs].map((fs) => fs.files.get(path)?.bytes);
		if (!same(his, content)) wrong.push(`${path}, Arthur's: ${shown(his)}`);
		const standIn = basia.engine.placeholderOf(path) !== null;
		if (!same(hers, standIn ? standInFor(path, files) : content)) wrong.push(`${path}, Basia's (${standIn ? 'a stand-in' : 'whole'}): ${shown(hers)}`);
	}
	for (const [who, fs] of [['Arthur', arthur.fs], ['Basia', basia.fs]] as const)
		for (const path of fs.files.keys()) if (!(path in files) && !/^(Notes|\.oxidian)\/|\.oxidian-part$/.test(path)) wrong.push(`${path} too, ${who}'s`);
	return wrong;
}

/** Every version the server has of its files, to tell whether anything went up. */
export const versionsOn = async (d: TestDevice) => JSON.stringify((await d.engine.api.snapshot()).files.map((f) => [f.path, f.version, f.deleted]).sort());

/**
 * @description Ends the app at every step of `act`, starts it again each time, and looks at what everyone has then
 *   (`wrongIn`). Then every stand-in left is opened, and all must be whole. Nothing may go up, nor be told, nor be
 *   fetched again at each pass.
 * @param act - what the device does; none: it starts, and takes in what happened since `from`
 * @returns every fault, with the step it followed, and the steps
 */
export async function closedAtEveryStep(on: OnDemand, from: DeviceState, act: ((run: Run) => Promise<unknown>) | null, files: Files = LIBRARY, vault?: MakeVault): Promise<{ faults: string[]; steps: string[] }> {
	const { steps } = (await runTo(from, on.pairing, act, undefined, vault)).power;
	// (Records of files that were only looked at again, and lists that say nothing of a file here, are left out.)
	const telling = momentsOf(steps).filter((m) => !m || (!/Notes\/|fid:|store (position|placeholder-moves|edit|device-)/.test(m.what) && m.nth! < 3));
	const before = await versionsOn(on.arthur);
	const faults: string[] = [];
	for (const moment of telling) {
		const next = startFrom(stateOf(await runTo(from, on.pairing, act, moment, vault)), on.pairing, vault);
		await next.ready;
		await settle(on, next, 2);
		const wrong = wrongIn(on, next, files);
		for (const path of next.engine.placeholders()) if (!(await next.engine.downloadNow(path))) wrong.push(`${path} doesn't open`);
		await settle(on, next, 1);
		const { chunks } = next;
		if (!wrong.length) wrong.push(...wrongIn(on, next, files).map((w) => `once opened: ${w}`));
		await settle(on, next, 1);
		if (next.chunks !== chunks) wrong.push(`${next.chunks - chunks} chunks fetched at each pass`);
		if ((await versionsOn(on.arthur)) !== before) wrong.push('something went up');
		wrong.push(...next.events.map((e) => `told ${JSON.stringify(e)}`));
		await next.engine.stop();
		faults.push(...wrong.map((w) => `ended after "${moment?.what ?? 'nothing'}"${moment && moment.nth! > 1 ? ` (${moment.nth})` : ''}: ${w}`));
		// The server is not as it was: what follows would only say so again.
		if ((await versionsOn(on.arthur)) !== before) break;
	}
	return { faults, steps };
}
