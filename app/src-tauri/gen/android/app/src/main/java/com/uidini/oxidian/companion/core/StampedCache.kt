package com.uidini.oxidian.companion.core

/**
 * A value read from files, kept until their stamp changes. The stamp is taken BEFORE reading, so a write that
 * lands while reading leaves the value stored under the older stamp, and the next `get` reads again: a race
 * costs a read, never a stale value.
 * @param stamp - what the value was read from, as it is now (`Store.stamp`); cheap
 * @param read - reads the value; costly
 */
class StampedCache<T : Any>(private val stamp: () -> String, private val read: () -> T) {
    /** The last value read, with the stamp taken before reading it. */
    @Volatile
    private var cached: Pair<String, T>? = null

    /** @description The value: the kept one while the stamp is unchanged, otherwise read again (and kept). */
    fun get(): T {
        val now = stamp()
        cached?.let { (at, value) -> if (at == now) return value }
        val value = read()
        cached = now to value
        return value
    }
}
