import { foldThreads, type Thread } from '@oxidian/comments/fold'
import type { MessageLine } from '@oxidian/comments/lines'
import { readLines } from '@oxidian/comments/section'
import type { IndexedFile } from './inbox'

/*
	──────────────────────────────
	   The vault's comment index
	──────────────────────────────
	Every Markdown file's comment threads, read once when the vault is ready and again whenever a file is
	created, changed, renamed or deleted (`index.ts` feeds the vault's events in). The inbox and the mention
	notice read it. Nothing is sent anywhere: it is worked out on each device from the files there.

	→ KEY: a file without the text `oxidian-comments` is not parsed at all; most notes have no comments.
	→ KEY: `fresh` (on each change) lists messages the index meets for the FIRST time this session. The first
	  full read fills the record without reporting anything, so loading never announces old messages; a
	  rename or a thread moved between files reports nothing either, since its ids are already known.
	→ GOTCHA: changes to one path are debounced, and a read that a newer read of the same path overtook is
	  dropped, so a slow read can't put an old version back.
	→ KEY: it runs only while Comments is on (`start`/`stop`, from the setting): with it off nothing is read,
	  and events are ignored. The first read reads only files that may hold a comments section by Obsidian's
	  metadata (`mayHold`, `sectionsMayHoldComments`), a few at a time with a pause between, so a big vault
	  doesn't hold up the start (or a phone).
	→ GOTCHA: that filter misses a note whose metadata is stale at the start (`vault-index.ts` reads it when its
	  metadata is read anew), and a comments section indented by hand under a list item, which Markdown makes
	  part of the list: the index finds that one only when the note next changes. Comments write the section
	  unindented, after a blank line.
*/

/** What the index reads the vault through. */
export interface IndexVault {
	/** Every Markdown file's path now. */
	files(): string[]
	/** A file's text (Obsidian's `cachedRead`). Rejects when it can't be read (gone, or mid-write). */
	read(path: string): Promise<string>
	/** Whether a file may hold a comments section, by what is known without reading it; true when unsure. */
	mayHold?(path: string): boolean
	/** Waits before the first read's next batch (idle time); a microtask when not given. */
	pause?(): Promise<void>
}

/** Section kinds that never hold an HTML comment: a note made only of these has no comments section. */
const PLAIN_SECTIONS: ReadonlySet<string> = new Set(['paragraph', 'heading', 'list', 'blockquote', 'callout', 'code', 'table', 'thematicBreak', 'yaml', 'math', 'footnoteDefinition'])

/**
 * @description Whether a note may hold a comments section, by Obsidian's metadata for it: a comments section is an
 *   HTML comment block (`<!-- oxidian-comments`), which CommonMark never makes part of a paragraph, so a note
 *   whose every section is a plain kind (`PLAIN_SECTIONS`) holds none. True when there is no metadata yet, and
 *   when the note ends in a math block: a `$$` never closed takes in everything after it, a comments section too
 *   (which `findSections` still reads, as it tracks only code fences).
 * @param sections - the note's sections (`CachedMetadata.sections`), or undefined when unknown
 */
export function sectionsMayHoldComments(sections: readonly { type: string }[] | undefined): boolean {
	if (!sections) return true
	if (sections.at(-1)?.type === 'math') return true
	return sections.some((section) => !PLAIN_SECTIONS.has(section.type))
}

/** A message the index met for the first time, and the file it is in. */
export interface FreshMessage {
	path: string
	message: MessageLine
}

/** What one update changed: the paths re-read or dropped, and the messages never held before. */
export interface IndexChange {
	paths: string[]
	/** Empty for the first full read and anything during it. */
	fresh: FreshMessage[]
}

/** The text that marks a file worth parsing. */
const MARKER = 'oxidian-comments'
/** How many files the first full read reads at once, before a pause. */
const LOAD_BATCH = 8

/** The vault's comment threads, per file, kept up to date. */
export class CommentIndex {
	#vault: IndexVault
	#delayMs: number
	/** Threads per file; files with none aren't held. */
	#files = new Map<string, readonly Thread[]>()
	/** Every message id met this session. */
	#known = new Set<string>()
	/** Per path, the number of the latest read; a read whose number is no longer the latest is dropped. */
	#generation = new Map<string, number>()
	#timers = new Map<string, ReturnType<typeof setTimeout>>()
	/** Paths whose read is in flight, and how many reads of each are. */
	#reading = new Map<string, number>()
	#running = new Set<Promise<void>>()
	#listeners = new Set<(change: IndexChange) => void>()
	#loaded = false
	#disposed = false
	/** Whether the index runs (Comments on); while it doesn't, nothing is read and events are ignored. */
	#on = false
	/** Counts starts and stops: a first read from before the last stop stops itself. */
	#session = 0

	/** @param delayMs - how long a path's changes settle before it is read again */
	constructor(vault: IndexVault, delayMs = 500) {
		this.#vault = vault
		this.#delayMs = delayMs
	}

	/** Whether the first full read has finished. */
	get loaded(): boolean {
		return this.#loaded
	}

	/** Every file holding threads, as the inbox reads them. */
	files(): IndexedFile[] {
		return [...this.#files].map(([path, threads]) => ({ path, threads }))
	}

	/** A file's threads, or none. */
	threadsOf(path: string): readonly Thread[] {
		return this.#files.get(path) ?? []
	}

	/**
	 * @description The paths that may hold comments now: every file holding threads, and every file changed or being
	 *   read whose new text the index hasn't taken in yet (it may have just gained a comment). Null before the
	 *   first full read, when the index can't tell.
	 */
	candidates(): string[] | null {
		if (!this.#loaded) return null
		return [...new Set([...this.#files.keys(), ...this.#timers.keys(), ...this.#reading.keys()])]
	}

	/** Calls `listener` after every update. Returns the unsubscribe. */
	subscribe(listener: (change: IndexChange) => void): () => void {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	/** Starts the index (Comments turned on, or on at the start): its first read runs, unless it is running. */
	start(): void {
		if (this.#disposed || this.#on) return
		this.#on = true
		void this.load()
	}

	/**
	 * Stops the index (Comments turned off): what it held is dropped (reported as one change), reads in flight
	 * change nothing, and nothing is read until it starts again.
	 */
	stop(): void {
		if (!this.#on) return
		this.#on = false
		this.#session++
		this.#loaded = false
		for (const path of [...this.#timers.keys(), ...this.#reading.keys(), ...this.#files.keys()]) this.#cancel(path)
		const held = [...this.#files.keys()]
		this.#files.clear()
		this.#known.clear()
		if (held.length) this.#emit({ paths: held, fresh: [] })
	}

	/**
	 * @description Reads every Markdown file that may hold comments, a batch at a time with a pause between,
	 *   without reporting any message as fresh; then reports one change listing every file that holds threads.
	 *   (`start` runs it; it starts the index too.)
	 */
	async load(): Promise<void> {
		this.#on = true
		const session = this.#session
		const mayHold = this.#vault.mayHold ?? (() => true)
		const paths = this.#vault.files().filter((path) => mayHold(path))
		const pause = this.#vault.pause ?? (() => Promise.resolve())
		const current = () => !this.#disposed && this.#session === session
		for (let start = 0; start < paths.length && current(); start += LOAD_BATCH) {
			if (start) await pause()
			if (!current()) return
			await Promise.all(paths.slice(start, start + LOAD_BATCH).map((path) => this.#refresh(path)))
		}
		if (!current()) return
		this.#loaded = true
		this.#emit({ paths: [...this.#files.keys()], fresh: [] })
	}

	/** A file was created or changed: it is read again once its changes settle. */
	changed(path: string): void {
		if (this.#disposed || !this.#on) return
		clearTimeout(this.#timers.get(path))
		this.#timers.set(
			path,
			setTimeout(() => {
				this.#timers.delete(path)
				this.#track(this.#refresh(path))
			}, this.#delayMs)
		)
	}

	/** A file was deleted: its threads leave the index. */
	deleted(path: string): void {
		if (this.#disposed || !this.#on) return
		this.#cancel(path)
		if (this.#files.delete(path)) this.#emit({ paths: [path], fresh: [] })
	}

	/**
	 * @description A file moved: its threads move with it (reporting nothing fresh, as every id is known), and it is
	 *   read again at its new path in case it changed too.
	 */
	renamed(from: string, to: string): void {
		if (this.#disposed || !this.#on) return
		this.#cancel(from)
		const threads = this.#files.get(from)
		if (threads) {
			this.#files.delete(from)
			this.#files.set(to, threads)
			this.#emit({ paths: [from, to], fresh: [] })
		}
		this.changed(to)
	}

	/** Runs every waiting change now and resolves once every read in flight has finished (tests, and unloading). */
	async flush(): Promise<void> {
		for (const [path, timer] of this.#timers) {
			clearTimeout(timer)
			this.#timers.delete(path)
			this.#track(this.#refresh(path))
		}
		while (this.#running.size) await Promise.all([...this.#running])
	}

	/** Stops: waiting changes are dropped, reads in flight change nothing, and nobody is told anything again. */
	dispose(): void {
		this.#disposed = true
		for (const timer of this.#timers.values()) clearTimeout(timer)
		this.#timers.clear()
		this.#listeners.clear()
	}

	/** Drops a path's waiting change and makes any read of it in flight stale. */
	#cancel(path: string): void {
		clearTimeout(this.#timers.get(path))
		this.#timers.delete(path)
		this.#generation.set(path, (this.#generation.get(path) ?? 0) + 1)
	}

	#track(run: Promise<void>): void {
		this.#running.add(run)
		void run.finally(() => this.#running.delete(run))
	}

	/** Reads one file and records its threads, reporting the change unless it is part of the first full read. */
	async #refresh(path: string): Promise<void> {
		const generation = (this.#generation.get(path) ?? 0) + 1
		this.#generation.set(path, generation)

		let text: string
		this.#reading.set(path, (this.#reading.get(path) ?? 0) + 1)
		try {
			text = await this.#vault.read(path)
		} catch (error) {
			// RECOVER: the file's last threads stay; its next change (or a delete) brings it up to date.
			console.warn(`Oxidian comments: could not read ${path} for the inbox`, error)
			return
		} finally {
			const left = (this.#reading.get(path) ?? 1) - 1
			if (left) this.#reading.set(path, left)
			else this.#reading.delete(path)
		}
		if (this.#disposed || this.#generation.get(path) !== generation) return

		const threads = text.includes(MARKER) ? foldThreads(readLines(text)) : []
		const had = this.#files.has(path)
		if (threads.length) this.#files.set(path, threads)
		else this.#files.delete(path)

		const fresh: FreshMessage[] = []
		for (const thread of threads) {
			for (const message of thread.messages) {
				if (this.#known.has(message.id)) continue
				this.#known.add(message.id)
				fresh.push({ path, message })
			}
		}
		if (this.#loaded && (had || threads.length)) this.#emit({ paths: [path], fresh })
	}

	#emit(change: IndexChange): void {
		for (const listener of [...this.#listeners]) listener(change)
	}
}

/**
 * @description Runs the index only while `enabled` says so: started or stopped now, and again whenever the setting
 *   changes.
 * @param onChange - subscribes to setting changes; returns the unsubscribe
 * @returns the unsubscribe
 */
export function runWhile(index: Pick<CommentIndex, 'start' | 'stop'>, enabled: () => boolean, onChange: (listener: () => void) => () => unknown): () => unknown {
	const follow = () => (enabled() ? index.start() : index.stop())
	follow()
	return onChange(follow)
}
