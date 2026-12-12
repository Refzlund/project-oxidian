/**
 * @description A bounded map that, when full, forgets the entry used longest ago (least recently used).
 * A hit counts as a use.
 *
 * → GOTCHA: a pass over more keys than it holds, in the same order each time, misses on every key (each
 *   is forgotten just before it comes round again). Size it above the largest set read in one pass.
 */
export class RecentCache<K, V> {
	/** In order of use, the least recent first (a `Map` keeps insertion order). */
	private readonly entries = new Map<K, V>()

	/** @param capacity - how many entries it holds at most (at least 1) */
	constructor(private readonly capacity: number) {}

	/**
	 * @description The value kept for `key`. Side effect: a hit makes it the most recently used.
	 * @returns the value, or undefined when it isn't kept
	 */
	get(key: K): V | undefined {
		if (!this.entries.has(key)) return undefined
		const value = this.entries.get(key) as V
		this.entries.delete(key)
		this.entries.set(key, value)
		return value
	}

	/** @description Keeps `value` for `key` as the most recently used, forgetting the least recently used when full. */
	set(key: K, value: V): void {
		this.entries.delete(key)
		if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value as K)
		this.entries.set(key, value)
	}

	/** How many entries it holds. */
	get size(): number {
		return this.entries.size
	}
}
