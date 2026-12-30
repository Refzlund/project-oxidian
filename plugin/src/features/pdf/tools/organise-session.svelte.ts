/*
	──────────────────────────────
	   Organising one PDF
	──────────────────────────────
	What the *Organise pages* dialog and the view's sidebar share while a PDF is organised: the input, the
	grid of collected changes (`OrganiseState`), whether *Apply* may rewrite the file (`InPlaceState`), the
	run of the current action, and the insert and save actions. The two places show the same session
	through the same components (`OrganiseBar`, `OrganiseGrid`), so organising works alike in both.

	→ KEY: nothing touches the file until *Apply* or *Save as new PDF*; *Discard* (or closing the dialog)
	  forgets the collected changes.
	→ GOTCHA: this module reaches `write/pages.ts` (through `organise-state.svelte.ts`), so it is loaded only
	  by `import()` from the dialog opener and the sidebar's organise tab.
*/

import type { App } from 'obsidian'
import type { PageNumber } from '../core/types'
import { organiseAction, type PagesTarget } from './actions'
import { InPlaceState } from './in-place-state.svelte'
import { describeChange } from './organise-plan'
import { OrganiseState } from './organise-state.svelte'
import { openPreview } from './pdfjs-pages'
import { askPassword, pickPdf } from './pick'
import { loadUnlocked, ToolRun, type InputPdf } from './session.svelte'
import { holdsWork } from '../../../shared/held-work'

/**
 * One PDF being organised (see the file's notes): its pages and the changes collected, and the actions that
 * add pages or write them. Made for an input already read; `close` lets go of what inserted pages opened.
 */
export class OrganiseSession {
	/** The grid: the pages as the collected changes make them, its selection, and undo. */
	readonly grid: OrganiseState
	/** Whether *Apply* may rewrite the original, and what it says about that (protection, links). */
	readonly inPlace: InPlaceState
	/** The action under way (reading an inserted PDF, writing): its progress and what went wrong. */
	readonly run = new ToolRun()
	/** What inserting said (pages that lose their own protection). */
	extraNotes = $state<string[]>([])
	/** Ends its saying that changes are collected (`holdsWork`). */
	readonly #notHeld: () => void

	constructor(
		readonly app: App,
		readonly input: InputPdf
	) {
		this.grid = new OrganiseState(() => input.pages)
		this.#notHeld = holdsWork('pages being organised', () => this.grid.steps.length > 0)
		this.inPlace = new InPlaceState(input)
	}

	/** The change collected so far, in words (`3 pages: 1 deleted, 2 moved`). */
	get summary(): string {
		return describeChange(this.input.pages, this.grid.view.slots, this.grid.view.map)
	}

	/** Where inserted pages go: after the last selected page, or null for the end. */
	get insertAt(): PageNumber | null {
		const after = this.grid.selected.length ? Math.max(...this.grid.selected) + 1 : null
		return after !== null && after <= this.grid.count ? after : null
	}

	/** Whether *Apply* is offered: the check allowed rewriting the file in place. */
	get applyOffered(): boolean {
		return this.inPlace.check?.kind === 'allowed'
	}

	/** Runs the in-place check once the input is unlocked (a dialog's or panel's effect calls this). */
	checkOnce(): void {
		if (!this.input.locked && this.inPlace.due) void this.run.run(`checking ${this.input.file.name}`, () => this.inPlace.load())
	}

	/**
	 * Inserts every page of a PDF given as bytes (picked, or scanned).
	 *
	 * @param before - 1-based position, or null for the end
	 */
	async insertBytes(bytes: Uint8Array, name: string, before: PageNumber | null, password?: string): Promise<void> {
		const doc = (await openPreview(bytes, password)).doc
		// A protected PDF's pages keep a password only inside a file that keeps a non-empty open password.
		const dropPassword = password !== undefined && !this.input.passwords?.user
		if (dropPassword) this.extraNotes = [...this.extraNotes, `Pages from ${name} lose its protection in this PDF.`]
		this.grid.insertFrom(before, { bytes, doc, name, pages: doc.numPages }, password, dropPassword)
	}

	/**
	 * Asks for a PDF and inserts its pages.
	 *
	 * @param before - 1-based position, or null for the end
	 */
	insertFromPdf(before: PageNumber | null): Promise<boolean> {
		return this.run.run('adding pages from another PDF', async () => {
			const file = await pickPdf(this.app, 'Pick the PDF whose pages to add')
			if (!file) return
			// Its pages take this PDF's protection, never its own: its owner password alone is enough.
			const source = await loadUnlocked(this.app, file, (pdf) => askPassword(this.app, pdf.file.name, pdf.prompt), { readOnly: true })
			if (source) await this.insertBytes(source.bytes, file.name, before, source.password)
		})
	}

	/**
	 * Makes scanned pages and inserts them.
	 *
	 * @param scanPages - the scan screen, resolving with the pages as a PDF (null when given up)
	 */
	insertScan(scanPages: () => Promise<Uint8Array | null>, before: PageNumber | null): Promise<boolean> {
		return this.run.run('adding scanned pages', async () => {
			const bytes = await scanPages()
			if (bytes) await this.insertBytes(bytes, 'the scan', before)
		})
	}

	/** Writes the collected changes: in place (*Apply*) or as a new PDF. */
	save(target: PagesTarget): Promise<boolean> {
		return this.run.run(`organising ${this.input.file.name}`, () => organiseAction(this.app, this.input, this.grid.steps, this.grid.count, target))
	}

	/** Frees what inserting opened (the session ends). */
	close(): void {
		this.#notHeld()
		this.grid.close()
	}
}
