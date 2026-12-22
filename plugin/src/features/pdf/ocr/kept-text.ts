import { ocrRelease } from './assets'
import type { OcrWord } from './words'

/*
	──────────────────────────────
	   Recognised text, kept on the device
	──────────────────────────────
	Reading a page takes seconds, so what was read is kept and a PDF opened again simply has its text. It's kept
	per PDF by the SHA-256 of its bytes, the languages it was read in and the engine that read it, a page at a
	time: a PDF that changed at all is another one, and its old text applies to nothing.

	→ KEY: kept in IndexedDB (`keptTextDatabase`), OUTSIDE the vault folder, and nowhere else. It holds the words of
	  the person's own papers, so it never goes into a note, nor into the plugin's folder: Oxidian's sync, Obsidian
	  Sync, Git or a cloud drive could carry either. Oxidian's sync carries vault files only
	  (`sync/local-store.ts` keeps its own state in IndexedDB for the same reason). It can always be made again.
	→ KEY: bounded (`keptTextLimit`): past it, the PDFs whose text was used longest ago go, whole.
	→ KEY: it goes with its PDF. An entry knows which files it was read for (`KeptEntry.places`); once each of them is
	  deleted or holds other bytes (a redacted or password-protected version saved over it), its words go too
	  (`left`, called by `kept-text-files.ts`). *Clear* in the settings drops everything (`clear`).
	→ NOTE: IndexedDB is shared by every vault on the computer: the same PDF in two vaults is read once.
	→ NOTE: what's kept is what the recogniser said (words and their boxes in the picture), not the text content made
	  of it, so a better `text-content.ts` applies to pages read before it.
	→ NOTE: a PDF that a password was typed for is kept for the session only (`KeptPdf.sessionOnly`): its words would
	  otherwise lie readable on the disk beside the file that hides them.
*/

/** The database recognised text is kept in. */
export const keptTextDatabase = 'oxidian-pdf-recognised-text'

/** How much is kept, in characters as stored: about a thousand dense pages. */
export const keptTextLimit = 50_000_000

/**
 * Which engine and which reading of its words the kept text is from: text from another isn't used. The release's
 * name (`ocr-assets-7.0.0`) changes with the engine and its models; raise the number when `words.ts` reads them
 * otherwise.
 */
export const recogniserVersion = `${ocrRelease.split('/').at(-2)}/1`

/** What was read on one page. */
export interface ReadPage {
	/** The words, in reading order; none for a page with nothing to read. */
	words: OcrWord[]
	/** The size of the picture they were read from (pixels). */
	picture: { width: number; height: number }
}

/** A PDF, as its kept text is looked up. */
export interface KeptPdf {
	/** SHA-256 of its bytes. */
	sha256: string
	/** Its length in bytes, so a PDF none was kept for is told without hashing it (`KeptText.mayHold`). */
	size: number
	/** The languages it's read in, in order. */
	languages: readonly string[]
	/** Its text is kept for this session only (see the file's notes). */
	sessionOnly?: boolean
	/** The file it was opened from (`placeIn`), so its text goes when that file does. */
	place?: string
}

/** One PDF's entry: what of it is kept, for the bound and for looking it up. */
export interface KeptEntry {
	key: string
	/** The PDF's length in bytes. */
	pdfSize: number
	/** When its text was last used (ms). */
	used: number
	/** Characters its pages take. */
	size: number
	/** The person asked for the whole PDF to be read, and some pages weren't when it closed. */
	unfinished?: boolean
	/** The files with these bytes its text was read or used for (`placeIn`). */
	places?: string[]
}

/** A file, in any vault on this computer: the vault's own id on this device, and the path in it. */
export const placeIn = (vault: string, path: string): string => `${vault}|${path}`

/** The path a place names in its vault (`placeIn`; a vault's id has no `|` in it). */
export const pathIn = (place: string): string => place.slice(place.indexOf('|') + 1)

/** Whether a place is a file, or lies in a folder, or in a vault (`placeIn(vault, '')`). */
const isAt = (place: string, at: string) => place === at || place.startsWith(pathIn(at) ? `${at}/` : at)

/** An entry with one more place (as it was when it has it, or there is none to add). */
const withPlace = (entry: KeptEntry, place: string | undefined): KeptEntry => (place === undefined || entry.places?.includes(place) ? entry : { ...entry, places: [...(entry.places ?? []), place] })

/** Where entries and pages are stored: `IndexedDbKeptText` in Obsidian, memory in the tests. */
export interface KeptTextStorage {
	entries(): Promise<KeptEntry[]>
	page(key: string, page: number): Promise<string | undefined>
	/** Stores an entry, and with it a page's text when given, both or neither. */
	put(entry: KeptEntry, page?: { page: number; text: string }): Promise<void>
	/** Deletes an entry and all its pages. */
	drop(key: string): Promise<void>
}

/** A PDF's key: its bytes, languages and recogniser. */
const keyOf = (pdf: KeptPdf) => `${pdf.sha256}|${pdf.languages.join('+')}|${recogniserVersion}`

/** Whether two name the same kept text: the same bytes, read in the same languages. */
export const samePdf = (a: KeptPdf, b: KeptPdf): boolean => keyOf(a) === keyOf(b)

/**
 * @description The entries to drop so the rest fit: those used longest ago first, never the one being written.
 * @param limit - the most characters all may take together
 */
export function entriesToDrop(entries: readonly KeptEntry[], limit: number, writing: string): string[] {
	let total = entries.reduce((sum, entry) => sum + entry.size, 0)
	const dropped: string[] = []
	for (const entry of entries.filter((e) => e.key !== writing).sort((a, b) => a.used - b.used)) {
		if (total <= limit) break
		dropped.push(entry.key)
		total -= entry.size
	}
	return dropped
}

/** A word as stored: a short list, edges as steps from its box's left (whole pixels, which is what the picture has). */
type StoredWord = [text: string, x0: number, y0: number, x1: number, y1: number, baseline: number, lineHeight: number, confidence: number, line: number, edges?: number[]]

const round = (n: number, to = 1) => Math.round(n * to) / to

/** A page's words as stored text. */
export function writePage({ words, picture }: ReadPage): string {
	const stored = words.map(({ text, box, baseline, lineHeight, confidence, line, edges }): StoredWord => {
		const word: StoredWord = [text, round(box.x0), round(box.y0), round(box.x1), round(box.y1), round(baseline, 10), round(lineHeight, 10), round(confidence), line]
		if (edges) word.push(edges.map((x) => round(x) - round(box.x0)))
		return word
	})
	return JSON.stringify({ w: picture.width, h: picture.height, words: stored })
}

/** The words `writePage` stored. */
export function readPage(text: string): ReadPage {
	const { w, h, words } = JSON.parse(text) as { w: number; h: number; words: StoredWord[] }
	return {
		picture: { width: w, height: h },
		words: words.map(([word, x0, y0, x1, y1, baseline, lineHeight, confidence, line, edges]) => ({ text: word, box: { x0, y0, x1, y1 }, baseline, lineHeight, confidence, line, ...(edges ? { edges: edges.map((x) => x + x0) } : {}) }))
	}
}

/** The recognised text kept on this device (see the file's notes). */
export class KeptText {
	/** Pages kept for the session only, by PDF key, and the files they're for: a password's PDF's, and those the disk refused. */
	#session = new Map<string, { pages: Map<number, string>; places: Set<string> }>()
	/** The last write: writes go one after another, each on the entries the one before left. */
	#writing: Promise<unknown> = Promise.resolve()
	#listeners = new Set<(pdf: KeptPdf, page: number) => void>()
	/** The PDFs, and files, whose use was remembered (`#touch`); forgotten when a file leaves its text. */
	#touched = new Set<string>()

	/**
	 * @param limit - the most characters kept (`keptTextLimit`)
	 * @param now - the time, for telling which PDFs were used longest ago
	 */
	constructor(
		private storage: KeptTextStorage,
		private limit = keptTextLimit,
		private now: () => number = Date.now
	) {}

	/** Whether text may be kept for a PDF of this many bytes: when not, there's no need to hash it. */
	async mayHold(pdfSize: number): Promise<boolean> {
		return this.#session.size > 0 || (await this.storage.entries()).some((entry) => entry.pdfSize === pdfSize)
	}

	/** What was read on a page (1-based); null when it hasn't been read (one read with nothing on it has no words). */
	async read(pdf: KeptPdf, page: number): Promise<ReadPage | null> {
		const key = keyOf(pdf)
		const text = this.#session.get(key)?.pages.get(page) ?? (await this.storage.page(key, page))
		if (text === undefined) return null
		this.#touch(key, pdf.place)
		return readPage(text)
	}

	/**
	 * Keeps what was read on a page, dropping older PDFs' text when there's too much, and tells those listening.
	 * A page the disk refuses is kept for the session (reported): the view has its text either way.
	 */
	async keep(pdf: KeptPdf, page: number, read: ReadPage): Promise<void> {
		const key = keyOf(pdf)
		const text = writePage(read)
		if (pdf.sessionOnly || !(await this.#store(key, pdf, page, text))) {
			const held = this.#session.get(key) ?? { pages: new Map<number, string>(), places: new Set<string>() }
			held.pages.set(page, text)
			if (pdf.place !== undefined) held.places.add(pdf.place)
			this.#session.set(key, held)
		}
		for (const listener of this.#listeners) listener(pdf, page)
	}

	/** Whether the person asked for the whole of this PDF to be read, and it was closed before it was. */
	async unfinished(pdf: KeptPdf): Promise<boolean> {
		const key = keyOf(pdf)
		return !!(await this.storage.entries()).find((entry) => entry.key === key)?.unfinished
	}

	/** Says whether a PDF is still to be read to its end (`unfinished`). Not remembered for one kept for the session. */
	async setUnfinished(pdf: KeptPdf, unfinished: boolean): Promise<void> {
		if (pdf.sessionOnly) return
		const key = keyOf(pdf)
		await this.#write(async () => {
			const entry = (await this.storage.entries()).find((e) => e.key === key)
			if (!!entry?.unfinished === unfinished) return
			const { unfinished: _was, ...rest } = entry ?? withPlace({ key, pdfSize: pdf.size, used: this.now(), size: 0 }, pdf.place)
			await this.storage.put(unfinished ? { ...rest, unfinished } : rest)
		})
	}

	/**
	 * The files text is kept for, among a file, a folder's, or a vault's (`placeIn(vault, '')`). When there are none,
	 * nothing need be looked at as they change.
	 */
	async places(at: string): Promise<string[]> {
		const all = [...[...this.#session.values()].flatMap((held) => [...held.places]), ...(await this.storage.entries()).flatMap((entry) => entry.places ?? [])]
		return [...new Set(all)].filter((place) => isAt(place, at))
	}

	/**
	 * A file (or a folder's every file) no longer holds the bytes its text was read from: that text is dropped, unless
	 * another file it was read or used for still has them.
	 * @param sha256 - the bytes the file holds now, whose own text stays; null when it's gone
	 */
	async left(place: string, sha256: string | null = null): Promise<void> {
		const stays = (key: string) => sha256 !== null && key.startsWith(`${sha256}|`)
		// (A file put back, and opened again, is linked to its text again.)
		this.#touched.clear()
		for (const [key, held] of this.#session) {
			if (stays(key)) continue
			const before = held.places.size
			for (const one of [...held.places]) if (isAt(one, place)) held.places.delete(one)
			if (before && !held.places.size) this.#session.delete(key)
		}
		await this.#write(async () => {
			for (const entry of await this.storage.entries()) {
				const places = entry.places?.filter((one) => !isAt(one, place))
				if (stays(entry.key) || !places || places.length === entry.places?.length) continue
				if (places.length) await this.storage.put({ ...entry, places })
				else await this.storage.drop(entry.key)
			}
		})
	}

	/** A file (or a folder, with its files) was renamed or moved: its text goes with it. */
	async moved(from: string, to: string): Promise<void> {
		const now = (place: string) => (isAt(place, from) ? to + place.slice(from.length) : place)
		for (const held of this.#session.values()) held.places = new Set([...held.places].map(now))
		await this.#write(async () => {
			for (const entry of await this.storage.entries()) if (entry.places?.some((place) => isAt(place, from))) await this.storage.put({ ...entry, places: entry.places.map(now) })
		})
	}

	/** How much is kept: PDFs, and characters as stored (about a byte each). */
	async total(): Promise<{ pdfs: number; size: number }> {
		const entries = (await this.storage.entries()).filter((entry) => entry.size > 0)
		const session = [...this.#session.values()].flatMap((held) => [...held.pages.values()])
		return {
			pdfs: new Set([...entries.map((entry) => entry.key), ...this.#session.keys()]).size,
			size: entries.reduce((sum, entry) => sum + entry.size, 0) + session.reduce((sum, text) => sum + text.length, 0)
		}
	}

	/** Drops all of it, of every PDF in every vault on this computer. */
	async clear(): Promise<void> {
		this.#session.clear()
		await this.#write(async () => {
			for (const entry of await this.storage.entries()) await this.storage.drop(entry.key)
		})
	}

	/** Tells `listener` each page read from now on, of any PDF, in any view (`samePdf` tells whose). @returns stops it */
	onKept(listener: (pdf: KeptPdf, page: number) => void): () => void {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	/** Stores a page on the disk; false when it couldn't be, or when one PDF alone would pass the bound. */
	async #store(key: string, pdf: KeptPdf, page: number, text: string): Promise<boolean> {
		try {
			return await this.#write(async () => {
				const entries = await this.storage.entries()
				const before = entries.find((entry) => entry.key === key)
				const replaced = before ? ((await this.storage.page(key, page))?.length ?? 0) : 0
				const entry: KeptEntry = { ...withPlace(before ?? { key, pdfSize: pdf.size, used: 0, size: 0 }, pdf.place), used: this.now(), size: (before?.size ?? 0) - replaced + text.length }
				if (entry.size > this.limit) return false
				// (Dropped before the page is written, so the bound holds on a disk that is nearly full.)
				for (const old of entriesToDrop([...entries.filter((e) => e.key !== key), entry], this.limit, key)) await this.storage.drop(old)
				await this.storage.put(entry, { page, text })
				return true
			})
		} catch (error) {
			console.error('[Oxidian] PDFs: recognised text could not be kept on this device; it lasts until Obsidian closes', error)
			return false
		}
	}

	/** Remembers that a PDF's text was used now, and for which file, once a session for each (a failure is reported). */
	#touch(key: string, place: string | undefined): void {
		const held = this.#session.get(key)
		if (held && place !== undefined) held.places.add(place)
		const touch = `${key}|${place ?? ''}`
		if (this.#touched.has(touch)) return
		this.#touched.add(touch)
		this.#write(async () => {
			const entry = (await this.storage.entries()).find((e) => e.key === key)
			if (entry) await this.storage.put({ ...withPlace(entry, place), used: this.now() })
		}).catch((error: unknown) => console.error('[Oxidian] PDFs: when recognised text was last used could not be remembered', error))
	}

	/** Runs a write once those before it are done, whether or not they worked. */
	#write<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#writing.then(work, work)
		this.#writing = next.catch(() => undefined)
		return next
	}
}

/** A database request's result. */
const done = <T>(request: IDBRequest<T>): Promise<T> =>
	new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result)
		request.onerror = () => reject(request.error)
	})

/** Recognised text in IndexedDB: an entry per PDF, and its pages under `[key, page]`. Opened when first asked. */
export class IndexedDbKeptText implements KeptTextStorage {
	#opening: Promise<IDBDatabase> | null = null

	constructor(private name = keptTextDatabase) {}

	#open(): Promise<IDBDatabase> {
		if (!this.#opening) {
			const request = indexedDB.open(this.name, 1)
			request.onupgradeneeded = () => {
				request.result.createObjectStore('entries', { keyPath: 'key' })
				request.result.createObjectStore('pages')
			}
			this.#opening = done(request)
			// (Not opened, or closed by the system later: opened again next time.)
			this.#opening.then(
				(db) => (db.onclose = () => (this.#opening = null)),
				() => (this.#opening = null)
			)
		}
		return this.#opening
	}

	/** Runs `work` in one transaction: all of it is stored, or none. */
	async #change(work: (entries: IDBObjectStore, pages: IDBObjectStore) => void): Promise<void> {
		const db = await this.#open()
		await new Promise<void>((resolve, reject) => {
			const change = db.transaction(['entries', 'pages'], 'readwrite')
			change.oncomplete = () => resolve()
			change.onabort = () => reject(change.error)
			change.onerror = () => reject(change.error)
			work(change.objectStore('entries'), change.objectStore('pages'))
		})
	}

	async entries(): Promise<KeptEntry[]> {
		return done((await this.#open()).transaction('entries').objectStore('entries').getAll() as IDBRequest<KeptEntry[]>)
	}

	async page(key: string, page: number): Promise<string | undefined> {
		return done((await this.#open()).transaction('pages').objectStore('pages').get([key, page]) as IDBRequest<string | undefined>)
	}

	put(entry: KeptEntry, page?: { page: number; text: string }): Promise<void> {
		return this.#change((entries, pages) => {
			entries.put(entry)
			if (page) pages.put(page.text, [entry.key, page.page])
		})
	}

	drop(key: string): Promise<void> {
		return this.#change((entries, pages) => {
			entries.delete(key)
			pages.delete(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]))
		})
	}
}

/** The one store of this Obsidian window, shared by every view. */
export const keptText = new KeptText(new IndexedDbKeptText())
