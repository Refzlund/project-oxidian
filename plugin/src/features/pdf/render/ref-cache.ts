/**
 * Shared things that are costly to open (PDF documents): each is opened once and handed to every user, and
 * kept a while after the last user lets go, so reopening a recent PDF is instant. At most `capacity` unused
 * ones are kept; the one let go of longest ago goes first. Things in use are never disposed of, however many.
 */
export class RefCache<V> {
	#entries = new Map<string, { value: V; refs: number; released: number }>()
	/** Counts releases, so "let go of longest ago" doesn't depend on the clock. */
	#tick = 0

	/**
	 * @param capacity - how many unused things are kept (8 on computers, 3 on phones for PDFs).
	 * @param dispose - frees one; called when it's evicted or forgotten.
	 */
	constructor(
		private capacity: number,
		private dispose: (value: V) => void
	) {}

	/** The thing under `key`, opened with `open` when it isn't held; the caller must `release` it once. */
	acquire(key: string, open: () => V): V {
		const entry = this.#entries.get(key)
		if (entry) {
			entry.refs++
			return entry.value
		}
		const value = open()
		this.#entries.set(key, { value, refs: 1, released: 0 })
		return value
	}

	/** One user lets go; unused things beyond the capacity are disposed of. */
	release(key: string): void {
		const entry = this.#entries.get(key)
		if (!entry || entry.refs === 0) return
		entry.refs--
		if (entry.refs === 0) entry.released = ++this.#tick
		this.#evict()
	}

	/** Drops a thing whatever its users (it failed to open, or its file changed), disposing of it. */
	forget(key: string): void {
		const entry = this.#entries.get(key)
		if (!entry) return
		this.#entries.delete(key)
		this.dispose(entry.value)
	}

	/** Disposes of everything (the plugin unloads). */
	clear(): void {
		for (const key of [...this.#entries.keys()]) this.forget(key)
	}

	/** The keys held, and how many users each has (for tests). */
	get held(): Record<string, number> {
		return Object.fromEntries([...this.#entries].map(([key, entry]) => [key, entry.refs]))
	}

	#evict(): void {
		const unused = [...this.#entries].filter(([, entry]) => entry.refs === 0).sort((a, b) => a[1].released - b[1].released)
		for (const [key] of unused.slice(0, Math.max(0, unused.length - this.capacity))) this.forget(key)
	}
}
