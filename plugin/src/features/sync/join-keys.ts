import { seedCodeHash } from '@oxidian/protocol'
import { generateKeys, type LocalStore, type StoredKeys } from '@oxidian/sync-client'

/*
	──────────────────────────────
	   The keys a join was asked for with
	──────────────────────────────
	A join code works once. When the server's answer to it is lost, or the new pairing (Obsidian writes its localStorage
	to the disk with a delay, so a phone that ends it right after a join may keep the pairing from before), the code is used and
	this device has nothing. But the server gives the very same device its answer again, and tells it by its key. So the
	keys are written down before the code is used, and every try with that code in that folder asks with the same ones.

	→ KEY: in a database of their own (IndexedDB), which is on the disk once it has taken a write. Never in the vault folder:
	  other programs read that, and it may be copied elsewhere.
	→ KEY: IndexedDB is shared by all vaults on a computer. So they are kept by the folder's own id too: a ready vault that is unpacked in
	  two folders joins from one of them only, and what was tried in one says nothing of the other.
*/

/** The database's name. */
const NAME = 'oxidian-joining'

/**
 * How long after its code was used a pairing may still get lost: Chromium writes localStorage down within seconds, or a minute
 * when much of it changes. Until then the join file and these keys stay.
 */
export const JOIN_SETTLES_MS = 10 * 60_000

/** What is kept of a join, by the hash of its code (`seedCodeHash`) and the folder's id. */
interface Tried {
	keys: StoredKeys
	/** When the code was first asked for with them. */
	at: number
}

type Database = LocalStore & { close(): Promise<void> }

const keyOf = async (code: string, folder: string) => `${await seedCodeHash(code)}/${folder}`

/** The keys of the joins this device asked for, until their pairings are settled. */
export class JoinKeys {
	/** See `JOIN_SETTLES_MS`. Tests replace it. */
	settlesMs = JOIN_SETTLES_MS

	/** @param open - opens a database by its name */
	constructor(private readonly open: (name: string) => Database) {}

	/**
	 * @description The keys to use a code with: those of the first try, or new ones, which are on the disk once this resolves.
	 * @param folder - the id of the folder that joins
	 * @throws what writing them throws: the code isn't to be used then
	 */
	async for(code: string, folder: string): Promise<StoredKeys> {
		const key = await keyOf(code, folder)
		return this.using(async (database) => {
			const before = await database.get<Tried>(key)
			if (before) return before.keys
			const keys = await generateKeys()
			await database.set(key, { keys, at: Date.now() } satisfies Tried, true)
			return keys
		})
	}

	/** @description The public key that a code was asked for with in a folder; null: it never was, or that pairing is settled. */
	async triedWith(code: string, folder: string): Promise<string | null> {
		const key = await keyOf(code, folder)
		return this.using(async (database) => (await database.get<Tried>(key))?.keys.publicKey ?? null)
	}

	/** How long the pairing with these keys may still get lost, in ms: 0 when it is settled, or wasn't made here. */
	unsettledFor({ publicKey }: StoredKeys): Promise<number> {
		return this.using(async (database) => {
			for (const key of await database.keys('')) {
				const tried = await database.get<Tried>(key)
				// (A clock that was set back makes it no longer than it is at first.)
				if (tried?.keys.publicKey === publicKey) return Math.min(Math.max(tried.at + this.settlesMs - Date.now(), 0), this.settlesMs)
			}
			return 0
		})
	}

	/** Forgets the keys of a pairing that is settled, or gone. */
	forget({ publicKey }: StoredKeys): Promise<void> {
		return this.using(async (database) => {
			for (const key of await database.keys('')) if ((await database.get<Tried>(key))?.keys.publicKey === publicKey) await database.delete(key)
		})
	}

	private async using<T>(run: (database: Database) => Promise<T>): Promise<T> {
		const database = this.open(NAME)
		try {
			return await run(database)
		} finally {
			await database.close()
		}
	}
}
