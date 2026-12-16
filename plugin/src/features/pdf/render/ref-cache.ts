/** A cache with a `limit` already holds that many things, all in use: a new one would pass it. */
export class RefCacheFull extends Error {
	constructor(readonly limit: number) {
		super(`At most ${limit} can be open at once`)
		this.name = 'RefCacheFull'
	}
}

/**
 * Shared things that are costly to open (PDF documents): each is opened once and handed to every user, and
 * kept a while after the last user lets go, so reopening a recent PDF is instant. At most `capacity` unused
 * ones are kept; the one let go of longest ago goes first. Things in use are never disposed of; with a
 * `limit`, no more than that many are held at all, and a new one is refused while all of them are in use.
 */
export class RefCache<V> {
	#entries = new Map<string, { value: V; refs: number; released: number }>()
	/** Counts releases, so "let go of longest ago" doesn't depend on the clock. */
	#tick = 0

	/**
	 * @param capacity - how many unused things are kept (8 on computers, 3 on phones for PDFs).
	 * @param dispose - frees one; called when it's evicted or forgotten.
	 * @param limit - how many may be held at all, in use or not (3 PDFs on phones); none when not given.
	 * @param thingOf - what a key is a version of, which `limit` counts: a new version of one held (a PDF that
	 *   changed, opened before its old version is let go of) replaces it rather than adding one. Each key is its
	 *   own thing by default.
	 */
	constructor(
		private capacity: number,
		private dispose: (value: V) => void,
		private limit = Number.POSITIVE_INFINITY,
		private thingOf: (key: string) => string = (key) => key
	) {}

	/**
	 * The thing under `key`, opened with `open` when it isn't held; the caller must `release` it once.
	 * @throws {RefCacheFull} when it isn't held and `limit` things are, all in use (unused ones make room first)
	 */
	acquire(key: string, open: () => V): V {
		const entry = this.#entries.get(key)
		if (entry) {
			entry.refs++
			return entry.value
		}
		this.#makeRoom(key)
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

	/** The things nobody uses, the one let go of longest ago first. */
	#unused(): string[] {
		return [...this.#entries]
			.filter(([, entry]) => entry.refs === 0)
			.sort((a, b) => a[1].released - b[1].released)
			.map(([key]) => key)
	}

	#evict(): void {
		const unused = this.#unused()
		for (const key of unused.slice(0, Math.max(0, unused.length - this.capacity))) this.forget(key)
	}

	/**
	 * Below the limit for `key`: a new version of a thing held needs no room; otherwise unused things go, the one
	 * let go of longest ago first, and it's refused when all are in use.
	 */
	#makeRoom(key: string): void {
		const held = () => new Set([...this.#entries.keys()].map(this.thingOf))
		if (held().has(this.thingOf(key))) return
		const unused = this.#unused()
		while (held().size >= this.limit) {
			const old = unused.shift()
			if (old === undefined) throw new RefCacheFull(this.limit)
			this.forget(old)
		}
	}
}
