/*
	──────────────────────────────
	   Thumbnails, drawn lazily
	──────────────────────────────
	The Pages tab asks for a page's thumbnail when its row comes near the viewport (an IntersectionObserver)
	and lets go when it leaves. Drawing goes through a short queue, a couple at a time, so a fast scroll
	through 1000 pages doesn't start 1000 renders; and finished canvases are kept in a small LRU for the
	session, so scrolling back shows them at once.

	→ KEY: one entry per page. A thumbnail drawn at another width or an older `thumbnailVersion` is still
	  handed out by `latest` while the fresh one draws, so a resize or a theme change never blanks the list.
	→ NOTE: an evicted canvas goes to `release`, which frees its memory only when it isn't on screen (a row
	  may still show it); the row lets go of it when it unmounts and the browser collects it then.
*/

/** A drawn thumbnail and what it was drawn for. */
export interface Thumbnail<C> {
	canvas: C
	/** The width it was drawn at, in CSS pixels. */
	width: number
	/** The page's `thumbnailVersion` when it was drawn. */
	version: string | number
}

/** How the cache draws and frees canvases; a canvas type stands in for `HTMLCanvasElement` in tests. */
export interface ThumbnailCacheOptions<C> {
	/** How many thumbnails to keep (fewer on phones). */
	capacity: number
	/** How many to draw at once. */
	concurrency: number
	/** A new, empty canvas. */
	create(): C
	/** Draws a page into the canvas at a width; rejects when it can't. */
	draw(page: number, canvas: C, width: number): Promise<void>
	/** Frees an evicted canvas's memory, if nothing shows it. */
	release(canvas: C): void
	/** A thumbnail couldn't be drawn (the cache carries on with the others). */
	report(page: number, error: unknown): void
}

/** A thumbnail waiting to be drawn or being drawn, and who wants it. */
interface Job<C> {
	page: number
	width: number
	version: string | number
	/** Called with the thumbnail once drawn. */
	listeners: Set<(thumbnail: Thumbnail<C>) => void>
}

/** The draw queue and LRU behind the Pages tab's thumbnails. */
export class ThumbnailCache<C> {
	/** Drawn thumbnails by page, least recently used first (a Map keeps insertion order). */
	#entries = new Map<number, Thumbnail<C>>()
	/** Jobs not started yet, in the order asked for. */
	#waiting = new Map<string, Job<C>>()
	/** Jobs being drawn. */
	#drawing = new Map<string, Job<C>>()
	#disposed = false

	constructor(private options: ThumbnailCacheOptions<C>) {}

	/** The page's newest thumbnail, at any width or version, marked as just used; undefined when none. */
	latest(page: number): Thumbnail<C> | undefined {
		const entry = this.#entries.get(page)
		if (!entry) return undefined
		this.#entries.delete(page)
		this.#entries.set(page, entry)
		return entry
	}

	/**
	 * Asks for a page's thumbnail at a width and version. Calls `ready` at once when it is cached, else once
	 * it is drawn.
	 * @returns a function that withdraws the request; a job nobody waits for any more is dropped if it
	 *   hasn't started (one already drawing finishes and is cached)
	 */
	request(page: number, width: number, version: string | number, ready: (thumbnail: Thumbnail<C>) => void): () => void {
		const cached = this.latest(page)
		if (cached && cached.width === width && cached.version === version) {
			ready(cached)
			return () => {}
		}
		const key = `${page}|${width}|${version}`
		let job = this.#drawing.get(key) ?? this.#waiting.get(key)
		if (!job) {
			job = { page, width, version, listeners: new Set() }
			this.#waiting.set(key, job)
		}
		job.listeners.add(ready)
		this.#pump()
		const asked = job
		return () => {
			asked.listeners.delete(ready)
			if (!asked.listeners.size) this.#waiting.delete(key)
		}
	}

	/** How many jobs are waiting and drawing (for tests and diagnostics). */
	get pending(): { waiting: number; drawing: number } {
		return { waiting: this.#waiting.size, drawing: this.#drawing.size }
	}

	/** Frees every cached canvas and stops drawing more; jobs already drawing are dropped when they finish. */
	dispose(): void {
		this.#disposed = true
		this.#waiting.clear()
		for (const entry of this.#entries.values()) this.options.release(entry.canvas)
		this.#entries.clear()
	}

	/** Starts waiting jobs while there is room. */
	#pump(): void {
		while (!this.#disposed && this.#drawing.size < this.options.concurrency && this.#waiting.size) {
			const [key, job] = this.#waiting.entries().next().value as [string, Job<C>]
			this.#waiting.delete(key)
			this.#drawing.set(key, job)
			void this.#draw(key, job)
		}
	}

	/** Draws one job, caches it and tells its listeners. */
	async #draw(key: string, job: Job<C>): Promise<void> {
		const canvas = this.options.create()
		try {
			await this.options.draw(job.page, canvas, job.width)
		} catch (error) {
			// RECOVER: this page shows an empty thumbnail; the others draw on.
			this.options.release(canvas)
			if (!this.#disposed) this.options.report(job.page, error)
			return
		} finally {
			this.#drawing.delete(key)
			this.#pump()
		}
		if (this.#disposed) return this.options.release(canvas)
		const thumbnail: Thumbnail<C> = { canvas, width: job.width, version: job.version }
		this.#store(job.page, thumbnail)
		for (const listener of job.listeners) listener(thumbnail)
	}

	/** Caches a thumbnail in place of the page's old one, evicting the least recently used past capacity. */
	#store(page: number, thumbnail: Thumbnail<C>): void {
		const old = this.#entries.get(page)
		this.#entries.delete(page)
		if (old) this.options.release(old.canvas)
		this.#entries.set(page, thumbnail)
		while (this.#entries.size > this.options.capacity) {
			const [oldest, entry] = this.#entries.entries().next().value as [number, Thumbnail<C>]
			this.#entries.delete(oldest)
			this.options.release(entry.canvas)
		}
	}
}
