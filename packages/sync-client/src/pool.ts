/**
 * @description Runs sync work a few files at a time. Each task names the keys it touches (paths, a rename's source
 *   and target, file ids); two tasks whose keys meet never run at once, and of two such tasks the one given first
 *   runs first, so every path's own order is kept while other paths overtake. A key ending in `/` is a folder: it
 *   meets every key inside it. Tasks also declare the chunk bytes they hold in flight; past the budget, the next
 *   task waits (one larger than the whole budget runs alone).
 *
 * → KEY: the engine's one queue still orders everything; a pool runs only inside one queued task (a scan, one page
 *   of the log), which waits for the pool to empty before it ends (`idle`). "Each path is written one at a time"
 *   (the YAOS lesson) is a per-path rule, which the keys keep.
 * → GOTCHA: two keys meet case-insensitively (Windows and macOS hold `A.md` and `a.md` as one file), so callers
 *   pass keys as they are and the pool compares them lower-cased.
 */
export class KeyedPool {
	private readonly running = new Set<Job>();
	private readonly waiting: Job[] = [];
	private bytes = 0;
	private readonly onChange: (() => void)[] = [];

	/**
	 * @param size - most tasks at once (1: one after another)
	 * @param budget - most bytes in flight at once, summed over running tasks
	 */
	constructor(
		readonly size: number,
		readonly budget: number
	) {
		if (!(size >= 1)) throw new Error('A pool runs at least one task at a time.');
	}

	/**
	 * Runs `task` once nothing that meets its keys is running or given before it, a place is free and its bytes fit.
	 * @param keys - what it touches: paths, folders (ending in `/`), ids
	 * @param bytes - chunk bytes it holds at once while it runs (0 for none)
	 * @returns what `task` returns; its failure is the caller's, and the pool goes on with the rest
	 */
	run<T>(keys: string[], bytes: number, task: () => Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const job: Job = {
				keys: keys.map((k) => k.toLowerCase()),
				bytes: Math.max(0, bytes),
				start: () => task().then(resolve, reject)
			};
			this.waiting.push(job);
			this.pump();
		});
	}

	/** Resolves once a task given now could start at once: fewer than `size` tasks running or waiting. */
	async vacancy(): Promise<void> {
		while (this.running.size + this.waiting.length >= this.size) await this.changed();
	}

	/** Resolves once every task given so far has finished (and nothing waits). */
	async idle(): Promise<void> {
		while (this.running.size || this.waiting.length) await this.changed();
	}

	/** How many tasks are running now. */
	get active(): number {
		return this.running.size;
	}

	private changed(): Promise<void> {
		return new Promise((resolve) => this.onChange.push(resolve));
	}

	private pump(): void {
		for (let i = 0; i < this.waiting.length && this.running.size < this.size; i++) {
			const job = this.waiting[i];
			const blocked = [...this.running].some((r) => meets(r, job)) || this.waiting.slice(0, i).some((w) => meets(w, job));
			if (blocked) continue;
			// Out of bytes: later tasks wait too, so a large file isn't overtaken forever by small ones.
			if (this.running.size && this.bytes + job.bytes > this.budget) break;
			this.waiting.splice(i--, 1);
			this.running.add(job);
			this.bytes += job.bytes;
			void job.start().finally(() => {
				this.running.delete(job);
				this.bytes -= job.bytes;
				this.pump();
			});
		}
		for (const fn of this.onChange.splice(0)) fn();
	}
}

/** A task the pool holds: its keys lower-cased, its bytes, and how to start it. */
interface Job {
	/** What it touches, lower-cased. */
	keys: string[];
	/** Chunk bytes it holds in flight while it runs. */
	bytes: number;
	/** Starts the task; settles when it has finished, whatever its outcome. */
	start(): Promise<void>;
}

/** Whether two tasks touch a common key: the same one, or a folder and something inside it. */
function meets(a: Job, b: Job): boolean {
	for (const x of a.keys) for (const y of b.keys) if (x === y || (x.endsWith('/') && y.startsWith(x)) || (y.endsWith('/') && x.startsWith(y))) return true;
	return false;
}
