import { MemoryFs, MemoryStore, SyncEngine, type DeviceInfo, type Keys, type Ports, type SocketLike, type VaultFs } from '@oxidian/sync-client';
import { SMALL_CHUNKS, until, type TestDevice } from './harness';

/*
	──────────────────────────────
	   Killing the app at every step
	──────────────────────────────
	A phone ends Obsidian at any moment. These run a device's engine over a vault and a store that stop dead right after
	one of its changes (each file or store change is one step): everything after it never happens and never answers,
	exactly as a killed app leaves its disk. A test then looks at what is on the disk, and starts the device again on it.

	→ GOTCHA: a kill is named by the step it follows, never by how many came before: files and notes sync at once, so
	  two runs make the same changes in another order, and counting them would pass over some moments by chance.
	→ NOTE: a step here is a whole file write or move. The plugin's own tests put its `ObsidianVaultFs` in between, so
	  there each step of a write is one (`code-update-kill.test.ts`).
*/

/** What a device's disk and store hold at one moment. */
export interface DeviceState {
	files: Map<string, { bytes: Uint8Array; mtime: number }>;
	data: Map<string, unknown>;
}

/** @description A copy of what a device holds now, to start the same device from many times. */
export const stateOf = (d: Pick<TestDevice, 'fs' | 'store'>): DeviceState => ({ files: new Map(d.fs.files), data: structuredClone(d.store.data) });

/** The change a device is killed right after: `what` (as `Power.steps` has it), the `nth` time it's made. */
export interface KillPoint {
	what: string;
	nth: number;
}

/** Counts the changes a running device makes, and stops it dead right after one of them. */
export class Power {
	/** The changes made, in order: `<what> <path or key>`. */
	readonly steps: string[] = [];
	/** Whether a step was refused: the app is dead. */
	cut = false;
	private last: boolean;

	/** @param kill - the change it's killed after; `null`: before any; none: never */
	constructor(private readonly kill?: KillPoint | null) {
		this.last = kill === null;
	}

	/** One change: resolves when it may happen; once the power is cut it never does. */
	step(what: string): Promise<void> {
		if (this.last) {
			this.cut = true;
			return new Promise(() => {});
		}
		this.steps.push(what);
		this.last = what === this.kill?.what && this.steps.filter((s) => s === what).length === this.kill.nth;
		return Promise.resolve();
	}

	/** `target`, with each of `methods` counted as one step before it happens. */
	wire<T extends object>(target: T, methods: readonly string[]): T {
		return new Proxy(target, {
			get: (t, key) => {
				const value = Reflect.get(t, key, t) as unknown;
				if (typeof value !== 'function') return value;
				const call = (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(t, args);
				if (!methods.includes(String(key))) return call;
				return async (...args: unknown[]) => {
					await this.step(`${String(key)} ${String(args[0])}`);
					return call(...args);
				};
			}
		});
	}
}

/** The pairing a device keeps across its starts. */
export interface Pairing {
	info: DeviceInfo;
	keys: Keys;
}

/** @description The pairing of a device the harness made, for starting it again outside the harness. */
export const pairingOf = (d: TestDevice): Pairing => ({ info: d.info, keys: (d.engine as unknown as { ports: { keys: Keys } }).ports.keys });

/** How a device is started, besides its state and pairing. */
export interface RunOptions {
	/** What it is killed right after (`null`: before its first change; none: it lives). */
	kill?: KillPoint | null;
	/** Its vault over `disk`, each of its own steps counted by `power` (default: the disk itself, a file at a time). */
	vault?: (disk: MemoryFs, power: Power) => VaultFs;
	/** Further ports of its engine. */
	ports?: Partial<Ports>;
}

/** A device started from a state, over its own copy of it. */
export interface Run {
	fs: MemoryFs;
	store: MemoryStore;
	engine: SyncEngine;
	power: Power;
	/** Resolves when the device is idle, or the moment its power is cut. */
	done(): Promise<void>;
	/** Ends it as the phone does: no goodbye, only its socket closed so the server lets go of it. */
	kill(): void;
}

/** @description Starts the paired device on a copy of `from`. */
export function startFrom(from: DeviceState, pairing: Pairing, options: RunOptions = {}): Run {
	const fs = new MemoryFs();
	for (const [path, file] of from.files) fs.files.set(path, file);
	const store = new MemoryStore();
	for (const [key, value] of structuredClone(from.data)) store.data.set(key, value);
	const power = new Power(options.kill);
	const engine = new SyncEngine({
		fs: options.vault?.(fs, power) ?? power.wire(fs, ['write', 'writeText', 'replaceText', 'rename', 'remove']),
		store: power.wire(store, ['set', 'delete']),
		keys: pairing.keys,
		device: pairing.info,
		fetch,
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		chunking: SMALL_CHUNKS,
		liveBatchMs: 0,
		...options.ports
	});
	const kill = () => {
		const inner = engine as unknown as { started: boolean; conn: { stop(): void }; cancelPoll(): void };
		inner.started = false;
		inner.cancelPoll();
		inner.conn.stop();
	};
	const done = async () => {
		let idle = false;
		let failed: unknown = null;
		void (async () => {
			await engine.start();
			await until(() => engine.connected || power.cut, 10_000);
			if (!power.cut) await engine.syncNow();
			idle = true;
		})().catch((e: unknown) => (failed = e));
		await until(() => idle || power.cut || failed !== null, 20_000);
		if (failed !== null) throw failed;
	};
	return { fs, store, engine, power, done, kill };
}

/**
 * @description Runs the device from `from` once to its end, then again for each change it made, killed right after it
 *   (and once before any).
 * @returns each run as its kill left it, with what it was killed after; last the whole one, killed after nothing (`at`
 *   null)
 */
export async function* killedAtEveryStep(from: DeviceState, pairing: Pairing, options: Omit<RunOptions, 'kill'> = {}): AsyncGenerator<{ run: Run; at: string | null }> {
	const whole = startFrom(from, pairing, options);
	await whole.done();
	whole.kill();
	const { steps } = whole.power;
	const points: (KillPoint | null)[] = [null, ...steps.map((what, i) => ({ what, nth: steps.slice(0, i + 1).filter((s) => s === what).length }))];
	for (const kill of points) {
		const run = startFrom(from, pairing, { ...options, kill });
		await run.done();
		run.kill();
		yield { run, at: kill ? `killed after "${kill.what}"${kill.nth > 1 ? ` (${kill.nth})` : ''}` : 'killed before anything' };
	}
	yield { run: whole, at: null };
}

/**
 * @description Kills the device at every step (`killedAtEveryStep`) and looks at what each kill leaves.
 * @param check - what's wrong with a disk as the kill left it (Obsidian couldn't start Oxidian from it, say), or null
 * @param healed - what's wrong with the disk after the device's next start and one more pass
 * @returns every fault found, each with the kill it followed, and the steps of the run that ended by itself
 */
export async function killEverywhere(
	from: DeviceState,
	pairing: Pairing,
	check: (fs: MemoryFs) => string | null,
	healed: (fs: MemoryFs) => string[],
	options: Omit<RunOptions, 'kill'> = {}
): Promise<{ faults: string[]; steps: string[] }> {
	const faults: string[] = [];
	let steps: string[] = [];
	for await (const { run, at } of killedAtEveryStep(from, pairing, options)) {
		if (at === null) steps = run.power.steps;
		const name = at ?? 'not killed';
		const why = check(run.fs);
		if (why) {
			// Not started again: a device that can't start Oxidian never mends itself.
			faults.push(`${name}: ${why}`);
			continue;
		}
		const next = startFrom(stateOf(run), pairing, options);
		await next.done();
		// Its first pass, then another, as the next minute brings.
		await next.engine.syncNow();
		await next.engine.stop();
		faults.push(...healed(next.fs).map((fault) => `${name}, started again: ${fault}`));
	}
	return { faults, steps };
}
