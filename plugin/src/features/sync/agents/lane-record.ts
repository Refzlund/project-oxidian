/*
	──────────────────────────────
	   Which folders are lanes
	──────────────────────────────
	Tells the calendar whether a note is in a lane of an AI access: there it stands for one in the folder the lane changes, or is
	only proposed, so it's no event beside that. The server's record says so (`LanesAnswer.folders`), not the folder's name: a
	person can have a `Lanes/Bowling club` of their own.

	→ KEY: only a folder named as a lane's is ever asked about. Until the server has said which it is, it's taken for one, as
	  a lane's copies come down in the same moment as its folder. Said once, it's kept on this device for the next start.
	→ KEY: with nobody to ask (no sync here, or a server from before lanes) a folder isn't one: its events are shown. Not before that
	  is known: the calendar starts before sync does.
*/

import type { App } from 'obsidian'
import { laneFolders } from '@oxidian/protocol'
import { foldPath } from '@oxidian/paths'

/** Where this device keeps what the server said last (per vault). */
const KEY = 'oxidian-lane-folders'

/** What is kept: folders as `foldPath` writes them. */
interface Said {
	lanes: string[]
	/** Named as a lane's, and none. */
	others: string[]
}

/** The lanes' folders as the server last told them. */
export class LaneRecord {
	#lanes: ReadonlySet<string>
	#others: ReadonlySet<string>
	/** Folders that came up since the server was last asked. */
	#unknown = new Set<string>()
	/** Null: there is nobody to ask. Undefined: that isn't known yet. */
	#ask: (() => void) | null | undefined = undefined
	readonly #listeners = new Set<() => void>()

	constructor(private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>) {
		const said = app.loadLocalStorage(KEY) as Partial<Said> | null
		const read = (list: unknown) => new Set(Array.isArray(list) ? list.filter((folder) => typeof folder === 'string') : [])
		this.#lanes = read(said?.lanes)
		this.#others = read(said?.others)
	}

	/** Whether a note is in a lane. One in a folder that isn't known yet has the server asked, and is in one until it answers. */
	has(path: string): boolean {
		const folders = laneFolders(path).map(foldPath)
		if (folders.some((folder) => this.#lanes.has(folder))) return true
		const unknown = folders.filter((folder) => !this.#others.has(folder))
		if (!unknown.length || this.#ask === null) return false
		for (const folder of unknown) this.#unknown.add(folder)
		this.#ask?.()
		return true
	}

	/** The folders to ask about. */
	unknown(): string[] {
		return [...this.#unknown]
	}

	/**
	 * @description Sets who asks the server when a folder comes up that isn't known; it may be called for every note there.
	 * @param ask - null when nobody can answer
	 */
	askWith(ask: (() => void) | null): void {
		const nobody = this.#ask === null
		this.#ask = ask
		// (What nobody could be asked about counted as none.)
		if (ask && nobody) this.#tell()
		if (ask || !this.#unknown.size) return
		this.#unknown.clear()
		this.#tell()
	}

	/**
	 * @description The server answered.
	 * @param folders - every lane's folder; null when its answer doesn't hold them all, and `lanes` are added to those known
	 * @param lanes - the folders of the lanes it lists
	 * @param asked - what `unknown` said before it was asked: of those, the ones that aren't lanes are now known not to be
	 */
	answered(folders: readonly string[] | null | undefined, lanes: readonly string[], asked: readonly string[]): void {
		const said = new Set([...(folders ?? this.#lanes), ...lanes].map(foldPath))
		const others = new Set([...this.#others, ...asked].filter((folder) => !said.has(folder)))
		for (const folder of asked) this.#unknown.delete(folder)
		if (same(said, this.#lanes) && same(others, this.#others)) return
		this.#lanes = said
		this.#others = others
		this.app.saveLocalStorage(KEY, { lanes: [...said], others: [...others] } satisfies Said)
		this.#tell()
	}

	/** Calls `fn` when a note `has` answered for may have another answer now; returns an unsubscribe. */
	onChange(fn: () => void): () => void {
		this.#listeners.add(fn)
		return () => this.#listeners.delete(fn)
	}

	#tell(): void {
		for (const fn of [...this.#listeners]) fn()
	}
}

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((folder) => b.has(folder))
