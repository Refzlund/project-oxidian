import type { Clock } from '@oxidian/sync-client';

/**
 * A line that carries so many bytes a second, shared by all answers on their way, in a time of its own: that goes by for the line alone, not
 * while a program computes. So it carries the same on a machine that has a lot to do.
 */
export class Line {
	/** The time by it, in milliseconds since it began. */
	private time = 0;
	private readonly began = Date.now();
	private readonly timers = new Set<{ at: number; fn: () => void }>();
	/** The answers on their way, by the bytes that are left of each. */
	private readonly under = new Set<{ left: number; done: () => void }>();
	/** The requests that the server is at, those whose answer hasn't begun to come, and when the last thing was asked for or came. */
	private atServer = 0;
	private waiting = 0;
	private touched = 0;

	/**
	 * @param bytesPerSecond - of all answers together
	 * @param refuses - what the server's answer is instead, for a request that it doesn't know
	 * @param waitMs - from a request until its answer begins to come
	 */
	constructor(
		private readonly bytesPerSecond: number,
		private readonly refuses: (url: string) => Response | void = () => {},
		private readonly waitMs = 100
	) {}

	/** For whoever is at this end of it. */
	readonly clock: Clock = {
		now: () => this.began + this.time,
		after: (ms, fn) => {
			const timer = { at: this.time + ms, fn };
			this.timers.add(timer);
			return () => void this.timers.delete(timer);
		}
	};

	readonly fetch = (async (url: string, init?: RequestInit) => {
		this.atServer++;
		const [answer, body] = await (async () => {
			const given = this.refuses(url) ?? (await fetch(url, init));
			return [given, await given.arrayBuffer()] as const;
		})().finally(() => this.atServer--);
		this.touched = performance.now();
		this.waiting++;
		await new Promise<void>((begins) => this.clock.after(this.waitMs, begins)).finally(() => this.waiting--);
		if (body.byteLength) await new Promise<void>((done) => this.under.add({ left: body.byteLength, done }));
		return new Response(answer.status === 204 ? null : body, { status: answer.status, headers: answer.headers });
	}) as typeof fetch;

	/** Lets so much of its time go by. What is on its way then doesn't come. */
	async run(ms: number): Promise<void> {
		for (const end = this.time + ms; ; ) {
			const idle = await this.quiet();
			const each = this.bytesPerSecond / 1000 / this.under.size;
			const next = Math.min(...[...this.timers].map(({ at }) => at), ...[...this.under].map(({ left }) => this.time + left / each), idle ? this.time + idle * IDLE_FAST : Infinity);
			if (next > end) return;
			for (const answer of this.under) answer.left -= (next - this.time) * each;
			this.time = Math.max(this.time, next);
			for (const answer of [...this.under].filter(({ left }) => left < 0.001)) {
				this.under.delete(answer);
				answer.done();
				this.touched = performance.now();
			}
			for (const timer of [...this.timers].filter(({ at }) => at <= this.time)) {
				this.timers.delete(timer);
				timer.fn();
				this.touched = performance.now();
			}
		}
	}

	/**
	 * Waits until whoever is at this end has done what it can with what came: that is when it asked for nothing for a moment.
	 * @returns with nothing on its way: how long it went on so after that, as it may wait for something else (its socket, say). Else 0
	 */
	private async quiet(): Promise<number> {
		for (;;) {
			const since = performance.now();
			await Bun.sleep(1);
			if (this.atServer) continue;
			const isIdle = !this.under.size && !this.waiting;
			if (performance.now() - this.touched >= (isIdle ? 200 : 5)) return isIdle ? performance.now() - since : 0;
		}
	}
}

/** How many times as fast the time goes by with nothing on its way. */
const IDLE_FAST = 5;
