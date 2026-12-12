import { describe, expect, test } from 'bun:test'
import { RecentCache } from './recent-cache'

describe('RecentCache', () => {
	test('when full it forgets the entry used longest ago, and a hit counts as a use', () => {
		const cache = new RecentCache<string, number>(2)
		cache.set('a', 1)
		cache.set('b', 2)
		expect(cache.get('a')).toBe(1)
		cache.set('c', 3)
		// `b` was used longest ago (`a` was just read).
		expect(cache.get('b')).toBeUndefined()
		expect(cache.get('a')).toBe(1)
		expect(cache.get('c')).toBe(3)
		expect(cache.size).toBe(2)
	})

	test('setting a kept key replaces its value and makes it the most recent, without forgetting another', () => {
		const cache = new RecentCache<string, boolean>(2)
		cache.set('a', true)
		cache.set('b', true)
		cache.set('a', false)
		expect(cache.size).toBe(2)
		cache.set('c', true)
		expect(cache.get('b')).toBeUndefined()
		expect(cache.get('a')).toBe(false)
	})

	test('a value that is falsy is still a hit', () => {
		const cache = new RecentCache<string, boolean>(1)
		cache.set('a', false)
		expect(cache.get('a')).toBe(false)
	})
})
