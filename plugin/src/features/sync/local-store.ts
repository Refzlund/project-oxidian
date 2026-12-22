import type { LocalStore } from '@oxidian/sync-client'

const STORE = 'kv'

/**
 * The engine's offline state in IndexedDB, outside the vault folder. IndexedDB is shared by every vault on the
 * computer, so the database's name tells pairings apart (`storeOf`): one per pairing, except for devices paired before
 * that, which keep one per vault and person (the engine checks whose it is, `StoreOfAnotherDevice`).
 */
export class IndexedDbStore implements LocalStore {
	private readonly db: Promise<IDBDatabase>

	constructor(name: string) {
		this.db = new Promise((resolve, reject) => {
			const open = indexedDB.open(name, 1)
			open.onupgradeneeded = () => open.result.createObjectStore(STORE)
			open.onsuccess = () => resolve(open.result)
			open.onerror = () => reject(open.error)
		})
	}

	private async run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
		const db = await this.db
		return new Promise((resolve, reject) => {
			const request = fn(db.transaction(STORE, mode).objectStore(STORE))
			request.onsuccess = () => resolve(request.result)
			request.onerror = () => reject(request.error)
		})
	}

	get<T>(key: string): Promise<T | undefined> {
		return this.run('readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
	}

	async set(key: string, value: unknown, sure = false): Promise<void> {
		if (!sure) return void (await this.run('readwrite', (s) => s.put(value, key)))
		// → GOTCHA: a request that succeeded isn't on the disk yet: its transaction still has to end. An app that ends in
		//   between, or a transaction that fails then, loses the value. `strict`: written through to the disk itself.
		const db = await this.db
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction(STORE, 'readwrite', { durability: 'strict' })
			transaction.oncomplete = () => resolve()
			transaction.onabort = () => reject(transaction.error)
			transaction.objectStore(STORE).put(value, key)
		})
	}

	async delete(key: string): Promise<void> {
		await this.run('readwrite', (s) => s.delete(key))
	}

	async keys(prefix: string): Promise<string[]> {
		const range = IDBKeyRange.bound(prefix, prefix + '\uffff')
		const keys = await this.run('readonly', (s) => s.getAllKeys(range))
		return keys.map(String)
	}

	async close(): Promise<void> {
		;(await this.db).close()
	}
}
