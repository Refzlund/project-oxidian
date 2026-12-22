import { afterEach, beforeEach, expect, test } from 'bun:test'
import { IndexedDbStore } from './local-store'

/*
	What sync writes down before it touches a file must be on the disk first, and a write the store has no room for must
	never be taken for one that's in it. IndexedDB says a write succeeded before its transaction has ended; an app that ends
	in between, or a full disk, has lost it. (Only as much of IndexedDB as the store asks for.)
*/

/** One transaction under way: `end` ends it, as the browser does once its data is written. */
interface Transaction {
	durability: string | undefined
	end(): void
	fail(error: Error): void
}

const before = globalThis.indexedDB
let under: Transaction[]
let kept: Map<string, unknown>
beforeEach(() => {
	under = []
	kept = new Map()
	const db = {
		transaction(_store: string, _mode: string, options?: { durability: string }) {
			const tx = { oncomplete: null, onabort: null, error: null } as { oncomplete: (() => void) | null; onabort: (() => void) | null; error: Error | null }
			const writes: (() => void)[] = []
			under.push({
				durability: options?.durability,
				end() {
					for (const write of writes) write()
					tx.oncomplete?.()
				},
				fail(error) {
					tx.error = error
					tx.onabort?.()
				}
			})
			return Object.assign(tx, {
				objectStore: () => ({
					put(value: unknown, key: string) {
						writes.push(() => kept.set(key, value))
						const request = { result: key, onsuccess: null as (() => void) | null }
						queueMicrotask(() => request.onsuccess?.())
						return request
					}
				})
			})
		}
	}
	globalThis.indexedDB = {
		open() {
			const request = { result: db, onsuccess: null as (() => void) | null }
			queueMicrotask(() => request.onsuccess?.())
			return request
		}
	} as unknown as IDBFactory
})
afterEach(() => {
	globalThis.indexedDB = before
})

/** Whether `promise` has settled by now, and how. */
async function state(promise: Promise<void>): Promise<string> {
	let now = 'waiting'
	promise.then(
		() => (now = 'written'),
		(e: Error) => (now = e.message)
	)
	await Bun.sleep(1)
	return now
}

test('a value written for sure waits until it is on the disk', async () => {
	const written = new IndexedDbStore('s').set('tree:a.png', 'being freed', true)
	expect(await state(written)).toBe('waiting')
	expect(under.map((t) => t.durability)).toEqual(['strict'])
	under[0].end()
	expect(await state(written)).toBe('written')
	expect(kept.get('tree:a.png')).toBe('being freed')
})

test('any other write does not wait for the disk, only for its own end', async () => {
	const written = new IndexedDbStore('s').set('position', 7)
	expect(await state(written)).toBe('waiting')
	expect(under.map((t) => t.durability)).toEqual(['default'])
	under[0].end()
	expect(await state(written)).toBe('written')
})

// (As Chromium does it on a full disk: the request succeeds, then its transaction is aborted.)
for (const sure of [true, false])
	test(`with no room left, a write ${sure ? 'for sure' : 'as any'} is not taken for written`, async () => {
		const written = new IndexedDbStore('s').set('doc:n1', 'words', sure)
		expect(await state(written)).toBe('waiting')
		under[0].fail(new Error('no room'))
		expect(await state(written)).toBe('no room')
		expect(kept.has('doc:n1')).toBe(false)
	})
