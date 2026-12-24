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

	private async read<T>(fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
		const db = await this.db
		return new Promise((resolve, reject) => {
			const request = fn(db.transaction(STORE, 'readonly').objectStore(STORE))
			request.onsuccess = () => resolve(request.result)
			request.onerror = () => reject(request.error)
		})
	}

	/**
	 * → GOTCHA: resolves once the transaction has ended, not once its request succeeded. Chromium finds out that there is no
	 *   room as the transaction ends: every request in it has succeeded by then, and nothing of it is kept. (Waiting for the
	 *   end costs nothing: 0.5 ms a write either way.)
	 * → GOTCHA: ended with `commit` right away. Left to the browser, a transaction ends only once this window has heard that its
	 *   requests succeeded, and is thrown away should the window close before that. Right after a folder is renamed Obsidian is busy
	 *   for long enough: closed then, the move was never written down, and all its files were deleted and sent anew at the next start.
	 * @param fn - makes all its requests at once: none can be added after it returns
	 */
	private async write(fn: (store: IDBObjectStore) => void, durability: IDBTransactionDurability = 'default'): Promise<void> {
		const db = await this.db
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction(STORE, 'readwrite', { durability })
			transaction.oncomplete = () => resolve()
			transaction.onabort = () => reject(transaction.error ?? new Error("This device's store stopped the write"))
			fn(transaction.objectStore(STORE))
			// (A phone's older WebView hasn't got it: there it ends as the browser sees fit.)
			transaction.commit?.()
		})
	}

	get<T>(key: string): Promise<T | undefined> {
		return this.read((s) => s.get(key) as IDBRequest<T | undefined>)
	}

	async set(key: string, value: unknown, sure = false): Promise<void> {
		// (`strict`: written through to the disk itself, so an app that ends or a power cut right after can't lose it.)
		await this.write((s) => s.put(value, key), sure ? 'strict' : 'default')
	}

	async delete(key: string): Promise<void> {
		await this.write((s) => s.delete(key))
	}

	async keys(prefix: string): Promise<string[]> {
		const range = IDBKeyRange.bound(prefix, prefix + '\uffff')
		const keys = await this.read((s) => s.getAllKeys(range))
		return keys.map(String)
	}

	async close(): Promise<void> {
		;(await this.db).close()
	}
}
