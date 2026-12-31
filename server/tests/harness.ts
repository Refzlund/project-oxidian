import {
	claimInvite,
	generateKeys,
	keysFrom,
	MemoryFs,
	MemoryStore,
	type NoteMerges,
	setupVault,
	SyncEngine,
	type DeviceInfo,
	type Clock,
	type Ports,
	type SocketLike
} from '@oxidian/sync-client';
import { fromBase64 } from '@oxidian/protocol';
import type { Platform } from '../src/http/router';
import { startLocalServer, type LocalServer } from '../src/local/server';

export const SMALL_CHUNKS = { min: 4 * 1024, avg: 16 * 1024, max: 64 * 1024 };

export interface TestDevice {
	name: string;
	info: DeviceInfo;
	fs: MemoryFs;
	store: MemoryStore;
	engine: SyncEngine;
	events: { type: string; value: unknown }[];
	online: boolean;
}

/** How a joining test device's engine is made, besides the world's own settings. */
export interface JoinOptions {
	/** What the device keeps, chosen before it joined (as the plugin passes a join file's). */
	joinChoices?: Ports['joinChoices'];
	/** Its local store (default: a fresh `MemoryStore`), for a test that needs a slow or pre-filled one. */
	store?: MemoryStore;
	/** Its local store chosen once its pairing is known (as the plugin names it by the pairing). Wins over `store`. */
	storeFor?: (info: DeviceInfo) => MemoryStore;
	/** Its vault (default: a fresh, empty `MemoryFs`), for a test that fills it before the engine starts. */
	fs?: MemoryFs;
	/** Its network (default: `fetch`), for a test that counts or holds requests. */
	fetch?: typeof fetch;
	/** Features' merges for notes no editor holds (as the plugin's sync feature gives every engine). */
	merges?: NoteMerges;
	/** Its timers (default: real ones), for a test that runs the engine's waits faster than real time. */
	clock?: Clock;
	/** Its sockets (default: real WebSockets to the server), for a test that cuts the device off the push. */
	socket?: (url: string) => SocketLike;
	/** What it writes to its debug log (`Ports.trace`), for a test that reads the timings. */
	trace?: Ports['trace'];
	/** Files it syncs at once, and the chunk bytes they may hold (`Ports.transfers`, `Ports.transferBytes`). */
	transfers?: number;
	transferBytes?: number;
	/** What an agent's machine has besides (`Ports.outgoing`, `ignored`, `deleteBrake`, `poll`, `joinedEmpty`, `rescoped`, `formerDevice`). */
	agent?: Pick<Ports, 'outgoing' | 'ignored' | 'deleteBrake' | 'poll' | 'joinedEmpty' | 'rescoped' | 'formerDevice'>;
	/** A phone: only its updater's changes to Oxidian's own code go up (`Ports.ownCodeByUpdaterOnly`). */
	ownCodeByUpdaterOnly?: boolean;
	/** Its network and mobile-data limits (`Ports.network`, `Ports.mobileData`), for a test of the limits. */
	network?: Ports['network'];
	mobileData?: Ports['mobileData'];
}

export class World {
	private static readonly ofDevice = new WeakMap<TestDevice, World>();
	/** The world a device was made in. */
	static of(device: TestDevice): World {
		return World.ofDevice.get(device)!;
	}

	readonly server: LocalServer;
	readonly vault: string;
	readonly devices: TestDevice[] = [];
	/** Each device's own per-device files (the setting), given to engines made after it's set. */
	deviceFiles: string[] = [];
	/** Devices that join take the vault's settings on their first sync (as the plugin does for a joining device). */
	adoptConfig = false;
	/** Live edits go out at once in tests, unless a test sets the real gathering time (`LIMITS.liveBatchMs`). */
	liveBatchMs = 0;
	/** The build each engine made after it's set reports at sign-in (none: as a device from before builds). */
	build: string | undefined = undefined;

	/** \caseInsensitive\: every device's vault treats letter case like Windows and macOS. */
	constructor(
		vault = 'v' + Math.random().toString(36).slice(2, 8),
		private readonly caseInsensitive = false,
		/**
		 * `noteLogMs`: tests log every live edit at once, unless they measure the real gathering (`LIMITS.noteLogMs`).
		 * `startAt`: where the server's clock starts, for tests whose answers depend on the date.
		 * `program`: the `oxidian` program it hands out, for a test that downloads it as an agent does.
		 */
		serverOptions: { noteLogMs?: number; startAt?: number; program?: Platform['program'] } = {}
	) {
		this.server = startLocalServer({ setupKey: 'setup-key', secret: 'test-secret', noteLogMs: 0, ...serverOptions });
		this.vault = vault;
	}

	private async boot(name: string, info: DeviceInfo, keys: Ports['keys'], joined = false, options: JoinOptions = {}): Promise<TestDevice> {
		const fs = options.fs ?? new MemoryFs(undefined, this.caseInsensitive);
		const store = options.storeFor?.(info) ?? options.store ?? new MemoryStore();
		const joinChoices = options.joinChoices;
		const engine = new SyncEngine({
			fs,
			store,
			keys,
			device: info,
			fetch: options.fetch ?? fetch,
			socket: options.socket ?? ((url) => new WebSocket(url) as unknown as SocketLike),
			clock: options.clock,
			trace: options.trace,
			transfers: options.transfers,
			transferBytes: options.transferBytes,
			presence: { name, color: '#f00' },
			chunking: SMALL_CHUNKS,
			deviceFiles: this.deviceFiles,
			adoptConfig: joined && this.adoptConfig,
			liveBatchMs: this.liveBatchMs,
			build: this.build,
			joinChoices,
			merges: options.merges,
			ownCodeByUpdaterOnly: options.ownCodeByUpdaterOnly,
			network: options.network,
			mobileData: options.mobileData,
			...options.agent
		});
		const events: TestDevice['events'] = [];
		for (const type of ['conflict', 'conflict-cap', 'notice', 'removed', 'plugin-waiting', 'config-adopted', 'file-removed', 'paused', 'refused', 'error', 'unsaved'] as const)
			engine.on(type, (value) => events.push({ type, value }));
		const device = { name, info, fs, store, engine, events, online: false };
		this.devices.push(device);
		World.ofDevice.set(device, this);
		return device;
	}

	async setup(name: string, options?: JoinOptions): Promise<TestDevice> {
		const keys = keysFrom(await generateKeys());
		const info = await setupVault(fetch, this.server.url, this.vault, { setupKey: 'setup-key', personName: name, deviceName: `${name}'s laptop` }, keys);
		return this.boot(name, info, keys, false, options);
	}

	/**
	 * A device that joined outside any engine (as the Windows setup program joins), with its pairing and keys: its
	 * engine is made as for `join`, not started.
	 */
	async joined(name: string, info: DeviceInfo, keys: Ports['keys'], options?: JoinOptions): Promise<TestDevice> {
		return this.boot(name, info, keys, true, options);
	}

	async join(code: string, name: string, deviceName: string, personName?: string, options?: JoinOptions): Promise<TestDevice> {
		const keys = keysFrom(await generateKeys());
		const info = await claimInvite(fetch, this.server.url, this.vault, { code, personName, deviceName }, keys);
		return this.boot(name, info, keys, true, options);
	}

	/** Lets every engine finish, several times over, until the vaults stop changing. */
	/**
	 * Lets every engine finish, several times over, until the vaults stop changing. Each round also moves the
	 * server's clock past the 30-second waits (new files held, loosening), unless `wait` is false.
	 */
	async settle(rounds = 4, wait = true): Promise<void> {
		for (let i = 0; i < rounds; i++) {
			await Promise.all(this.devices.filter((d) => d.online).map((d) => d.engine.syncNow()));
			if (wait) this.server.advance(31_000);
			await Bun.sleep(20);
		}
	}

	async stop(): Promise<void> {
		await Promise.all(this.devices.filter((d) => d.online).map((d) => d.engine.stop()));
		await this.server.stop();
	}
}

export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await Bun.sleep(10);
	}
	throw new Error('timed out waiting');
}

export function randomBytes(n: number, seed: number): Uint8Array {
	const out = new Uint8Array(n);
	let s = seed;
	for (let i = 0; i < n; i++) {
		s = (s * 1664525 + 1013904223) >>> 0;
		out[i] = s >>> 24;
	}
	return out;
}

/** A while passes on a device since it last wrote into its files: whatever another program saves there now, it has read since (`JustWritten`). */
export function readSince(d: TestDevice, ms = 60_000): void {
	const { justWritten } = (d.engine as unknown as { ctx: { justWritten: { now: () => number } } }).ctx;
	const { now } = justWritten;
	justWritten.now = () => now() + ms;
}

/** Every visible file of a device, path → text (or byte length for binaries). */
export function snapshot(fs: MemoryFs): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [path, f] of [...fs.files].sort(([a], [b]) => a.localeCompare(b))) {
		out[path] = /\.(md|txt|json|canvas|css)$/.test(path) ? new TextDecoder().decode(f.bytes) : `<${f.bytes.length} bytes>`;
	}
	return out;
}

export async function online(d: TestDevice): Promise<void> {
	d.online = true;
	await d.engine.start();
}

export async function offline(d: TestDevice): Promise<void> {
	d.online = false;
	await d.engine.stop();
}

/**
 * Everything the server sent to a person's devices (HTTP and sockets), as text, with the base64 Yjs updates inside
 * JSON decoded too, so a leak test's search sees note text however it travelled.
 */
export function sentText(world: World, d: TestDevice): string {
	return world.server
		.sentTo(d.info.personId)
		.map((b) => {
			const text = new TextDecoder().decode(b);
			const decoded = [...text.matchAll(/"update":"([A-Za-z0-9+/=]+)"/g)].map((m) => new TextDecoder().decode(fromBase64(m[1])));
			return [text, ...decoded].join('\n');
		})
		.join('\n');
}
