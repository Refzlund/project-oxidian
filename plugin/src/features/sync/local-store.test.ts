import { afterEach, beforeEach, expect, test } from 'bun:test'
import { IndexedDbStore } from './local-store'

/*
	What sync writes down before it touches a file must be on the disk first, and a write the store has no room for must
	never be taken for one that's in it. IndexedDB says a write succeeded before its transaction has ended; an app that ends
	in between, or a full disk, has lost it. (Only as much of IndexedDB as the store asks for.)

	Seen in Obsidian (1.16.2): a window closed right after a folder was renamed. The write was begun in time each time; its
	transaction was kept when it had been ended with `commit`, and never when that was left to the browser.
*/

/** One transaction under way: `end` ends it, as the browser does once its data is written. */
interface Transaction {
	durability: string | undefined
	end(): void
	fail(error: Error): void
	/** The store ended it itself (`commit`): it's kept, whatever becomes of the window. */
	committed: boolean
}

const before = globalThis.indexedDB
let under: Transaction[]
let kept: Map<string, unknown>
/** Whether the browser has `commit`; and what each request throws, if it does. */
let knowsCommit: boolean
let refuses: Error | null
/** The window closes: of what is under way, only what was committed is kept. Nobody hears of anything any more. */
const windowCloses = () => under.filter((t) => t.committed).forEach((t) => t.end())
beforeEach(() => {
	under = []
	kept = new Map()
	knowsCommit = true
	refuses = null
	const db = {
		transaction(_store: string, _mode: string, options?: { durability: string }) {
			const tx = { oncomplete: null, onabort: null, error: null } as { oncomplete: (() => void) | null; onabort: (() => void) | null; error: Error | null }
			const writes: (() => void)[] = []
			const underWay: Transaction = {
				durability: options?.durability,
				committed: false,
				end() {
					for (const write of writes) write()
					tx.oncomplete?.()
				},
				fail(error) {
					tx.error = error
					tx.onabort?.()
				}
			}
			under.push(underWay)
			/** One request. (As the browser: none after `commit`.) */
			const asks = (write: () => void) => {
				if (refuses) throw refuses
				if (underWay.committed) throw new Error('The transaction is not active.')
				writes.push(write)
				const request = { result: undefined, onsuccess: null as (() => void) | null }
				queueMicrotask(() => request.onsuccess?.())
				return request
			}
			return Object.assign(tx, {
				...(knowsCommit ? { commit: () => void (underWay.committed = true) } : {}),
				objectStore: () => ({
					put: (value: unknown, key: string) => asks(() => kept.set(key, value)),
					delete: (key: string) => asks(() => kept.delete(key))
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

test('what was written, or taken away, right before the window closes is kept', async () => {
	const store = new IndexedDbStore('s')
	kept.set('folder-moves', 'an old one')
	void store.set('move-coming:1', { from: 'Recipes', to: 'Kitchen' })
	void store.set('tree:a.png', 'being freed', true)
	void store.delete('folder-moves')
	// (Until the database is open, and not until anything was heard of the writes.)
	while (under.length < 3) await null
	windowCloses()
	expect([...kept]).toEqual([
		['move-coming:1', { from: 'Recipes', to: 'Kitchen' }],
		['tree:a.png', 'being freed']
	])
})

test('a browser without `commit` writes as before', async () => {
	knowsCommit = false
	const written = new IndexedDbStore('s').set('position', 7)
	expect(await state(written)).toBe('waiting')
	under[0].end()
	expect(await state(written)).toBe('written')
	expect(kept.get('position')).toBe(7)
})

test('a request the browser refuses at once reaches whoever wrote, and nothing is committed', async () => {
	refuses = new Error('could not be cloned')
	expect(await state(new IndexedDbStore('s').set('position', () => {}))).toBe('could not be cloned')
	expect([under[0].committed, kept.size]).toEqual([false, 0])
})
