/*
	──────────────────────────────
	   Mobile data limits
	──────────────────────────────
	What a phone syncs over mobile data, by the person's limits (`MOBILE_DATA_FILE`, read through `Ports.mobileData`)
	and the network it is on (`Ports.network`). On Wi-Fi nothing is limited. On mobile data, a file transfer (any file
	that isn't a note: attachments, and the vault's settings and plugins) is refused when the file is over the size
	limit or would take the last rolling hour past its cap, and a pass's new files wait when there are more of them
	than the person allows. Refused transfers wait for Wi-Fi or for the hour to make room; the engine then resumes them.

	→ KEY: notes (their live documents) are never limited, and neither is anything the person asks for themselves
	  (`byPerson`: opening a file not downloaded yet, restoring a version). Those still count in the hour.
	→ KEY: refusing is a thrown `WaitingForWifi`, raised before a single byte travels. Every catch that could see one
	  treats it as "later", never as a failure to report.
	→ GOTCHA: `byPerson` marks the engine's whole queue while its task runs. That is sound only because every
	  transfer runs inside the engine's queue, one task at a time (`SyncEngine.enqueue`): nothing automatic can run
	  beside the person's task and slip through under the mark.
*/
import type { PathClass } from '@oxidian/paths';
import { MOBILE_DATA_DEFAULTS, stricterLimits, type MobileDataLimits, type MobileDataSettings } from '@oxidian/protocol';
import type { Clock, LocalStore } from './ports';
import type { TransferGate } from './transfers';

/**
 * Store key: the mobile-data bytes of the last hour, one `[minute start ms, bytes]` pair per minute that had any,
 * oldest first: at most 60 pairs, whatever the number of transfers.
 */
export const MOBILE_METER = 'mobile-data-meter';

/** The meter's bucket: bytes are counted per minute, so a minute's bytes leave the hour together. */
const MINUTE_MS = 60_000;

/** The rolling window `bytesPerHour` counts over. */
export const HOUR_MS = 60 * 60 * 1000;

/** The network a phone is on, as the plugin tells it (`Ports.network`). */
export interface NetworkState {
	/** On mobile data (or another network that costs by use). */
	mobile: boolean;
	/** Abroad: the `roaming` limits hold rather than `home`. */
	roaming: boolean;
	/** Whether the phone is abroad can't be told (the phone app's word on it is stale): the stricter of the two hold. */
	roamingUnknown?: boolean;
}

/** Why a file waits for Wi-Fi: over the size limit, the hour's cap reached, or too many new files at once. */
export type WaitReason = 'size' | 'hour' | 'files';

/**
 * @description Whether a path of this class is one of the person's own files in the vault (an attachment, a PDF, a
 *   text file), rather than a note or the vault's settings and plugins. Only those may stand in a pile of new files
 *   (`newFilesWait`) or arrive as a placeholder while they wait: an empty stand-in for a settings file is read as
 *   empty settings, and a plugin's files land only together (plugin staging).
 */
export const ownFile = (cls: PathClass): boolean => cls === 'text' || cls === 'binary';

/** A transfer refused on mobile data: it waits for Wi-Fi, or (`hour`) for the rolling hour to make room. */
export class WaitingForWifi extends Error {
	constructor(readonly reason: WaitReason) {
		super(reason === 'hour' ? "Waiting: this hour's mobile data for sync is used up" : 'Waiting for Wi-Fi');
		this.name = 'WaitingForWifi';
	}
}

/** The engine's mobile-data policy and its hourly meter (see the file's banner). */
export class MobileData implements TransferGate {
	private settings: MobileDataSettings = structuredClone(MOBILE_DATA_DEFAULTS);
	/** The meter, loaded from the store on first use. */
	private samples: [number, number][] | null = null;
	/** Tasks of the person's own running (see `byPerson`). */
	private personal = 0;
	/** Files waiting for Wi-Fi now, by path, with why: what the status says. */
	readonly waiting = new Map<string, WaitReason>();

	/**
	 * @param network - the phone's network now; none (a desktop): never on mobile data
	 * @param read - the person's limits as they are now (the plugin reads `MOBILE_DATA_FILE`); none: the defaults
	 * @param refused - hears each refusal (the engine wakes itself when the hour makes room)
	 */
	constructor(
		private readonly store: LocalStore,
		private readonly clock: Clock,
		private readonly network?: () => NetworkState,
		private readonly read?: () => Promise<MobileDataSettings>,
		private readonly refused?: (reason: WaitReason) => void
	) {}

	/**
	 * @description Reads the person's limits again (before each batch of transfers: a pass, a read of the log).
	 * @throws what reading them throws (the caller keeps the limits it had, and reports it)
	 */
	async refresh(): Promise<void> {
		if (this.read) this.settings = await this.read();
	}

	/** @description The limits that hold now, or null on Wi-Fi (nothing is limited). */
	limits(): MobileDataLimits | null {
		const net = this.network?.();
		if (!net?.mobile) return null;
		if (net.roamingUnknown) return stricterLimits(this.settings.home, this.settings.roaming);
		return net.roaming ? this.settings.roaming : this.settings.home;
	}

	/**
	 * @description Why a transfer of `bytes` would wait now, or null when it may go. The person's own transfers
	 *   always may (`byPerson`).
	 */
	async waitsFor(bytes: number): Promise<WaitReason | null> {
		const limits = this.personal ? null : this.limits();
		if (!limits) return null;
		const { maxFileBytes, bytesPerHour } = limits;
		if (maxFileBytes === 'never' || (maxFileBytes !== 'always' && bytes > maxFileBytes)) return 'size';
		if (bytesPerHour !== 'unlimited' && (await this.usedThisHour()) + bytes > bytesPerHour) return 'hour';
		return null;
	}

	/**
	 * @description Why files that only travel together (a plugin's code) would wait now, or null when all may go: one of
	 *   them over the size limit, or their sum past the hour's cap. Each alone could still fit where all of them don't.
	 * @param sizes - each file's bytes
	 */
	async waitsForAll(sizes: number[]): Promise<WaitReason | null> {
		for (const bytes of sizes) {
			const why = await this.waitsFor(bytes);
			if (why) return why;
		}
		const limits = this.personal ? null : this.limits();
		if (!limits || limits.bytesPerHour === 'unlimited') return null;
		return (await this.usedThisHour()) + sizes.reduce((n, bytes) => n + bytes, 0) > limits.bytesPerHour ? 'hour' : null;
	}

	/** @throws `WaitingForWifi` when the file at `path` (`bytes` long) must wait (see `waitsFor`); remembered for the status */
	async check(path: string, bytes: number): Promise<void> {
		const reason = await this.waitsFor(bytes);
		if (reason === null) return;
		this.hold(path, reason);
		throw new WaitingForWifi(reason);
	}

	/** The file at `path` waits, for `reason`: remembered for the status, and told to whoever wakes the engine. */
	hold(path: string, reason: WaitReason): void {
		this.waiting.set(path, reason);
		this.refused?.(reason);
	}

	/** The file at `path` went: it no longer waits. */
	passed(path: string): void {
		this.waiting.delete(path);
	}

	/** @description Counts `bytes` that travelled, when on mobile data (bytes over Wi-Fi cost nothing). */
	async spent(bytes: number): Promise<void> {
		if (bytes <= 0 || !this.network?.().mobile) return;
		const samples = await this.meter();
		const minute = Math.floor(this.clock.now() / MINUTE_MS) * MINUTE_MS;
		const last = samples.at(-1);
		if (last && last[0] === minute) last[1] += bytes;
		else samples.push([minute, bytes]);
		await this.store.set(MOBILE_METER, samples);
	}

	/**
	 * @description Whether `count` new files found by a pass wait for Wi-Fi, all together (the person dropped a pile of
	 *   pictures in: none goes up on mobile data until Wi-Fi). Never on Wi-Fi.
	 */
	newFilesWait(count: number): boolean {
		const limits = this.limits();
		if (!limits || limits.waitAboveFiles === 'never') return false;
		return count > limits.waitAboveFiles;
	}

	/**
	 * @description When the hour's cap next makes room: an hour after the minute of the oldest bytes still counted
	 *   (the minute's start, so up to a minute earlier than an hour after the bytes themselves). Null when nothing is counted.
	 */
	async roomAt(): Promise<number | null> {
		const samples = await this.meter();
		return samples.length ? samples[0][0] + HOUR_MS : null;
	}

	/** @description Runs the person's own request: nothing it transfers is refused. */
	async byPerson<T>(run: () => Promise<T>): Promise<T> {
		this.personal++;
		try {
			return await run();
		} finally {
			this.personal--;
		}
	}

	/** Mobile-data bytes counted in the last hour. */
	private async usedThisHour(): Promise<number> {
		return (await this.meter()).reduce((n, [, bytes]) => n + bytes, 0);
	}

	/** The meter, without what has left the rolling hour. */
	private async meter(): Promise<[number, number][]> {
		this.samples ??= (await this.store.get<[number, number][]>(MOBILE_METER)) ?? [];
		const since = this.clock.now() - HOUR_MS;
		while (this.samples.length && this.samples[0][0] <= since) this.samples.shift();
		return this.samples;
	}
}
