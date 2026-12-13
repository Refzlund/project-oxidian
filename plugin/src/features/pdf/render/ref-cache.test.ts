import { expect, test } from 'bun:test'
import { RefCache, RefCacheFull } from './ref-cache'

/** A cache of strings that records what it disposed of. */
function cache(capacity: number) {
	const disposed: string[] = []
	const opened: string[] = []
	const refs = new RefCache<string>(capacity, (value) => disposed.push(value))
	const take = (key: string) => refs.acquire(key, () => (opened.push(key), `doc ${key}`))
	return { refs, take, disposed, opened }
}

test('a thing is opened once and shared by every user', () => {
	const { refs, take, opened } = cache(2)
	expect(take('a')).toBe('doc a')
	expect(take('a')).toBe('doc a')
	expect(opened).toEqual(['a'])
	expect(refs.held).toEqual({ a: 2 })
})

test('unused things are kept up to the capacity, the one let go of longest ago going first', () => {
	const { refs, take, disposed } = cache(2)
	for (const key of ['a', 'b', 'c']) take(key)
	refs.release('b')
	refs.release('a')
	refs.release('c')
	// b was let go of first.
	expect(disposed).toEqual(['doc b'])
	expect(refs.held).toEqual({ a: 0, c: 0 })
	// Taking a again makes it in use; it's no longer a candidate.
	take('a')
	take('d')
	refs.release('d')
	expect(disposed).toEqual(['doc b'])
	take('e')
	refs.release('e')
	expect(disposed).toEqual(['doc b', 'doc c'])
})

test('things in use are never disposed of, however many there are', () => {
	const { refs, take, disposed } = cache(1)
	for (const key of ['a', 'b', 'c', 'd']) take(key)
	expect(disposed).toEqual([])
	expect(Object.keys(refs.held)).toEqual(['a', 'b', 'c', 'd'])
})

test('a capacity of 0 disposes of each thing as its last user lets go', () => {
	const { refs, take, disposed } = cache(0)
	take('a')
	take('a')
	refs.release('a')
	expect(disposed).toEqual([])
	refs.release('a')
	expect(disposed).toEqual(['doc a'])
	// An extra release is ignored.
	refs.release('a')
	expect(disposed).toEqual(['doc a'])
})

test('forget drops a thing at once, in use or not, and the next user opens it afresh', () => {
	const { refs, take, disposed, opened } = cache(3)
	take('a')
	refs.forget('a')
	expect(disposed).toEqual(['doc a'])
	take('a')
	expect(opened).toEqual(['a', 'a'])
	refs.clear()
	expect(disposed).toEqual(['doc a', 'doc a'])
	expect(refs.held).toEqual({})
})

test('with a limit: unused things make room for a new one, and a new one is refused while all are in use', () => {
	const disposed: string[] = []
	const refs = new RefCache<string>(3, (value) => disposed.push(value), 3)
	const take = (key: string) => refs.acquire(key, () => `doc ${key}`)
	for (const key of ['a', 'b', 'c']) take(key)
	refs.release('b')
	refs.release('a')
	// The fourth closes the one let go of longest ago.
	expect(take('d')).toBe('doc d')
	expect(disposed).toEqual(['doc b'])
	expect(refs.held).toEqual({ a: 0, c: 1, d: 1 })
	take('a')
	// Three in use: a fourth is refused, and nothing is opened or closed for it.
	expect(() => take('e')).toThrow(RefCacheFull)
	expect(disposed).toEqual(['doc b'])
	expect(refs.held).toEqual({ a: 1, c: 1, d: 1 })
	// One already held is shared, limit or not.
	expect(take('c')).toBe('doc c')
})
