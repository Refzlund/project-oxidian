import type { TFile, Vault } from 'obsidian'
import { companionPathFor, readCompanionHeader } from '../core/companion'
import { storedPageLabels } from '../own/labels'

/*
	──────────────────────────────
	   Page labels for link labels
	──────────────────────────────
	An unaliased link reads the PDF's own page label (`Paper, p. iv`, `label.ts`) without opening the PDF: a view
	that read the labels keeps them in the companion note's header (`own/labels.ts`), and this reads that
	header, once per change of the note, for every link to the PDF.

	→ KEY: a PDF without a companion note, or one keeping no labels, reads as page numbers; nothing here ever
	  makes a note, and a note sync keeps on demand is read as it is here (its placeholder holds no block, so
	  numbers), never downloaded for a label.
	→ KEY: `now` answers at once from what was read, and starts a read when the note changed since; those who
	  draw labels hear when what it answers changes (`onChange`), so a label drawn as a number before the
	  note was read is drawn again.
	→ GOTCHA: the labels count only for the PDF the note's header was placed against: a PDF of another size
	  is another one (it changed, and no view has opened it since to place its annotations again), so numbers.
*/

/** The page labels links read, and word when they change: what `register.ts` and `live-preview.ts` use. */
export interface PageLabelSource {
	/** The PDF's labels as known now (null for numbers); starts a read when its note changed since the last. */
	now(pdf: TFile): string[] | null
	/** The PDF's labels once any read under way or needed is done. Never rejects. */
	fresh(pdf: TFile): Promise<string[] | null>
	/** Hears every change of what `now` answers for some PDF; returns a function that stops it. */
	onChange(listener: () => void): () => void
	/** Counts those changes, so an editor can tell it has labels to draw again. */
	readonly version: number
}

/** What the labels are read with: Obsidian's vault. */
type NoteReader = Pick<Vault, 'getFileByPath' | 'cachedRead'>

/** One companion note as last read for its labels. */
interface Entry {
	/** The note's modification time and size when read (or being read); `''` until a read is needed. */
	stamp: string
	/** The size of the PDF its header was placed against, when it says. */
	size: number | undefined
	/** The labels it keeps for that PDF, made plain (`storedPageLabels`); null for none. */
	labels: string[] | null
	/** The read under way, if any; it settles once the entry holds what it read. */
	reading: Promise<void> | null
}

/** A note's file as it stands: a new stamp is a change. */
const stampOf = (file: TFile) => `${file.stat.mtime}:${file.stat.size}`

/** Whether two answers are the same labels. */
const sameLabels = (a: readonly string[] | null, b: readonly string[] | null) => a === b || (!!a && !!b && a.length === b.length && a.every((label, index) => label === b[index]))

/** Companion notes' page labels, read once per change of each note (see above). */
export class PageLabelCache implements PageLabelSource {
	#version = 0
	/** By companion note path; one per PDF a link was drawn for, with or without a note. */
	#entries = new Map<string, Entry>()
	#listeners = new Set<() => void>()

	constructor(private readonly vault: NoteReader) {}

	get version(): number {
		return this.#version
	}

	now(pdf: TFile): string[] | null {
		const entry = this.#entry(pdf)
		return entry.size !== undefined && entry.size !== pdf.stat.size ? null : entry.labels
	}

	async fresh(pdf: TFile): Promise<string[] | null> {
		await this.#entry(pdf).reading
		return this.now(pdf)
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	/**
	 * A note changed, appeared or went (the vault's `create`, `modify` and `delete`): one whose PDF a link was
	 * drawn for is read again (or, gone, keeps nothing), and those listening hear if its labels changed.
	 * @param path - the changed file's path; any file, most of them no companion note
	 */
	noteChanged(path: string): void {
		const entry = this.#entries.get(path)
		if (!entry) return
		const file = this.vault.getFileByPath(path)
		// (Read again whatever its stamp: a write within the clock's tick keeps it.)
		if (file) this.#read(entry, file)
		else this.#take(entry, { size: undefined, labels: null })
	}

	/** The PDF's entry, with a read started when its note changed since the last one (none while it has no note). */
	#entry(pdf: TFile): Entry {
		const path = companionPathFor(pdf.path)
		let entry = this.#entries.get(path)
		if (!entry) {
			entry = { stamp: '', size: undefined, labels: null, reading: null }
			this.#entries.set(path, entry)
		}
		const file = this.vault.getFileByPath(path)
		if (file && entry.stamp !== stampOf(file)) this.#read(entry, file)
		return entry
	}

	/** Reads the note's header for its labels; a newer read started meanwhile wins. */
	#read(entry: Entry, file: TFile): void {
		entry.stamp = stampOf(file)
		const reading: Promise<void> = this.vault.cachedRead(file).then(
			(text) => {
				if (entry.reading !== reading) return
				const header = readCompanionHeader(text)
				this.#take(entry, { size: header?.size, labels: header && storedPageLabels(header) })
			},
			(error: unknown) => {
				if (entry.reading !== reading) return
				// What was read before stands, until the note changes: not read again for every label drawn meanwhile.
				entry.reading = null
				console.error('[Oxidian] PDFs: a companion note couldn’t be read for its page labels', error)
			}
		)
		entry.reading = reading
	}

	/** What was read becomes the entry's; listeners hear when it differs from what it held. */
	#take(entry: Entry, read: Pick<Entry, 'size' | 'labels'>): void {
		entry.reading = null
		if (entry.size === read.size && sameLabels(entry.labels, read.labels)) return
		entry.size = read.size
		entry.labels = read.labels
		this.#version++
		for (const listener of [...this.#listeners]) listener()
	}
}
