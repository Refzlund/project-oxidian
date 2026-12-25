import type { Clock } from './ports';

/*
	──────────────────────────────
	  Files that go one after another
	──────────────────────────────
	A program that deletes a folder does it file by file, and may take minutes. Looked at one by one, each is a single delete like any, and
	most of a vault was gone before anybody could count it. A wave is a row of such files, each missing soon after the one before. The
	engine (`SyncEngine.countGone`) lets none of them go before the last one has.

	→ KEY: a file makes it longer once as it goes and once as it comes back, so a program that writes one and the same file again and again
	  doesn't keep the others waiting. One that always makes others does: a file waits no longer than `LONGEST_WAIT_MS` (engine.ts) for the end.
	→ KEY: a file that went again waits as long as any from that moment on, by itself (`waitsFor`). Over for the others, the wave says nothing of it: it
	  may have gone just now, as it did all the times before, and be there again in a moment.
*/
export class Wave {
	/** Its files, by their ids. One that is there again stays in it. */
	readonly files = new Set<string>();
	/** When the first of them went, or the earliest that it may have; null as long as there is none. */
	since: number | null = null;
	private readonly back = new Set<string>();
	/** Its files that went again, each with when that was, and what ends its own wait. */
	private readonly again = new Map<string, { since: number; stop: () => void }>();
	private quietEnds: (() => void) | null = null;

	/**
	 * @param quiet - how long nothing may happen to it, in milliseconds, until it's over; asked each time something did
	 * @param ended - told then, and again once a file that it still waited for by itself has had its time, or is there
	 */
	constructor(
		private readonly clock: () => Clock,
		private readonly quiet: () => number,
		private readonly ended: () => void
	) {}

	/** Whether more may follow. */
	get goesOn(): boolean {
		return this.quietEnds !== null;
	}

	/** Whether it had files, and no more will follow: what is to become of them can be said now. (Not of those that wait by themselves.) */
	get over(): boolean {
		return this.files.size > this.again.size && !this.goesOn;
	}

	/** Whether anything of it is still waited for. */
	get waits(): boolean {
		return this.goesOn || this.again.size > 0;
	}

	/** Whether this file of it is, and may be there again any moment. */
	waitsFor(fileId: string): boolean {
		return this.goesOn || this.again.has(fileId);
	}

	/**
	 * A file went, for the first time or again.
	 * @param since - when, as far as is known: just now, or at some time after that
	 */
	went(fileId: string, since = this.clock().now()): void {
		if (this.files.has(fileId)) return this.wentAgain(fileId, since);
		this.since = Math.min(this.since ?? Infinity, since);
		this.files.add(fileId);
		this.goOn();
	}

	/** This file of it was there just now, and may be gone again by the time that it's looked at: from here on it waits by itself. */
	wasThere(fileId: string): void {
		if (this.files.has(fileId)) this.wentAgain(fileId, this.clock().now());
	}

	/** This file of it was counted: it's there, or goes now. Nothing of it is waited for. */
	isSettled(fileId: string): void {
		this.again.get(fileId)?.stop();
		this.again.delete(fileId);
	}

	private wentAgain(fileId: string, since: number): void {
		this.again.get(fileId)?.stop();
		const stop = this.clock().after(this.quiet(), () => {
			this.again.delete(fileId);
			if (!this.goesOn) this.ended();
		});
		this.again.set(fileId, { since, stop });
	}

	/** A file of it is there again (of any other file this says nothing). */
	cameBack(fileId: string): void {
		if (!this.files.has(fileId)) return;
		this.again.get(fileId)?.stop();
		if (this.again.delete(fileId) && !this.waits) this.ended();
		if (this.back.has(fileId)) return;
		this.back.add(fileId);
		if (this.goesOn) this.goOn();
	}

	/** It lasts for another while from now. */
	goOn(): void {
		this.quietEnds?.();
		this.quietEnds = this.clock().after(this.quiet(), () => {
			this.quietEnds = null;
			this.ended();
		});
	}

	/** This file is no part of it after all. */
	without(fileId: string): void {
		this.again.get(fileId)?.stop();
		this.again.delete(fileId);
		this.files.delete(fileId);
	}

	/** Nothing of it is waited for any more. Its files are still known. */
	halt(): void {
		this.quietEnds?.();
		this.quietEnds = null;
		for (const { stop } of this.again.values()) stop();
		this.again.clear();
	}

	/** It's settled what becomes of its files: the next one begins a new wave. So do those that still wait by themselves, with nothing said of any other. */
	clear(): void {
		this.quietEnds?.();
		this.quietEnds = null;
		this.files.clear();
		this.back.clear();
		this.since = null;
		for (const [fileId, { since }] of this.again) {
			this.files.add(fileId);
			this.since = Math.min(this.since ?? Infinity, since);
		}
	}
}
