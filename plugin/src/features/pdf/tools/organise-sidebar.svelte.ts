/*
	──────────────────────────────
	   Organising in the sidebar
	──────────────────────────────
	The PDF view's sidebar organises pages (design → Changing the original): its *Organise pages* tab
	widens into the grid, and the Pages tab's page menu (turn, duplicate, delete, insert) and its dragged
	pages (or Alt+Up/Down) collect their change into the same grid and show the tab, where *Apply* or *Save as
	new PDF* writes them all.
	*Extract to a new PDF* writes its pages at once, since it leaves the PDF as it is.

	→ KEY: one `SidebarOrganise` per sidebar (per view), holding the session for the PDF the view shows; let go
	  (its documents closed) when the sidebar closes for good (`releaseSidebar`, from the tab's cleanup).
	  Page numbers from the Pages tab are the PDF's on disk; the grid's positions move as changes are
	  collected, so menu actions translate them (`gridPositions`).
	→ KEY: a session follows its file: when the PDF changed on disk (after *Apply*, or a sync) and nothing
	  is collected, the next use reads it again. With changes collected it is kept, and *Apply* refuses
	  (`replaceInPlace`) rather than overwrite the newer file.
	→ GOTCHA: this module reaches the writers (through the session); `sidebar-organise.ts` loads it with
	  `import()` the first time the tab or a menu item is used. The tab's panel is mounted by
	  `organise-panel.ts`, so this module holds no Svelte components.
*/

import { Notice, type App, type TFile } from 'obsidian'
import type { PageNumber } from '../core/types'
import type { SidebarSource } from '../view/sidebar/source'
import { extractAction } from './actions'
import { gridDropAt, gridPositions } from './organise-plan'
import { OrganiseSession } from './organise-session.svelte'
import { askPassword } from './pick'
import { loadInput, loadUnlocked } from './session.svelte'
import { whileWorking } from '../../../shared/held-work'

/** The PDF a view shows and the password it opened it with, as the sidebar's tab and menu need them. */
export interface ViewLink {
	/** The PDF the view shows now. */
	file: TFile
	/** The password the view opened it with (its open or owner password); null when it asked for none. */
	password: string | null
	/** On a phone: the scan screen uses the camera through the file picker. */
	phone: boolean
}

/** What came of a page-menu action (see `collect`), or of pages dragged (`collectMove`: also `already` and `unchanged`). */
export type CollectOutcome = 'collected' | 'locked' | 'gone' | 'cancelled' | 'already' | 'unchanged'

/** What a page-menu item collects into the grid. */
export type PageAction = 'turn-left' | 'turn-right' | 'duplicate' | 'delete' | 'insert-blank' | 'insert-pdf' | 'insert-scan'

/** A sidebar's organising: the session for the PDF its view shows (see the file's notes). */
export class SidebarOrganise {
	/** Raw: the session is replaced whole, never changed in place from here. */
	session = $state.raw<OrganiseSession | null>(null)
	/** The PDF couldn't be read: why. */
	error = $state('')
	/** What the session's file was when it was read (`path:mtime:size`). */
	#stamp = ''
	/** The file last asked for (`path:mtime:size`): a read for any other finds it isn't wanted when it ends. */
	#wanted = ''
	/** The read under way, and the file it reads; a read of another file starts its own. */
	#loading: { stamp: string; read: Promise<OrganiseSession | null> } | null = null

	constructor(readonly app: App) {}

	/**
	 * The session for the PDF the view shows: the one held, unless its file changed on disk and nothing is
	 * collected, or it is another file.
	 * @returns null when the view moved on to another PDF (or file version) while this one was read: its session
	 *   is never installed, so *Apply* can't write the PDF the view no longer shows
	 */
	current(link: ViewLink): Promise<OrganiseSession | null> {
		const stamp = `${link.file.path}:${link.file.stat.mtime}:${link.file.stat.size}`
		const held = this.session
		const samePdf = held?.input.file.path === link.file.path
		// (Asked for even when the held session answers: a read of another file still under way is then not wanted.)
		this.#wanted = stamp
		if (held && samePdf && (stamp === this.#stamp || held.grid.steps.length)) return Promise.resolve(held)
		if (this.#loading?.stamp !== stamp) {
			const read = this.#read(link, stamp).finally(() => {
				if (this.#loading?.read === read) this.#loading = null
			})
			this.#loading = { stamp, read }
		}
		return this.#loading.read
	}

	/**
	 * Reads a PDF into a new session, which replaces the one held, unless another file was asked for meanwhile.
	 * @returns the session; null when it was no longer wanted
	 * @throws when the PDF can't be read (and says why in `error`) while it is still wanted
	 */
	async #read(link: ViewLink, stamp: string): Promise<OrganiseSession | null> {
		try {
			const input = await loadInput(this.app, link.file, link.password ?? undefined)
			if (this.#wanted !== stamp) return null
			const left = this.session
			// (The tab follows the view: what was collected for the PDF it showed before goes, and the person is told.)
			const dropped = !!left?.grid.steps.length && left.input.file.path !== input.file.path
			if (dropped && left) new Notice(`Organise pages: the changes collected for ${left.input.file.name} were let go, as the view shows ${input.file.name} now.`)
			left?.close()
			this.session = new OrganiseSession(this.app, input)
			this.#stamp = stamp
			this.error = ''
			return this.session
		} catch (error) {
			// RECOVER: a PDF the view no longer shows has nothing to say in the tab; the newer read speaks for it.
			if (this.#wanted !== stamp) return null
			this.error = error instanceof Error ? error.message : String(error)
			throw error
		}
	}

	/** Forgets the session (*Discard*, or after *Apply* or *Save as new PDF* wrote it). */
	discard(): void {
		this.session?.close()
		this.session = null
		this.#stamp = ''
	}
}

/** Each sidebar's organising, by its view's sidebar source. */
const sidebars = new WeakMap<SidebarSource, SidebarOrganise>()

/** The organising of a sidebar, made the first time it is asked for. */
export function organiseFor(app: App, source: SidebarSource): SidebarOrganise {
	let held = sidebars.get(source)
	if (!held) sidebars.set(source, (held = new SidebarOrganise(app)))
	return held
}

/**
 * Lets a sidebar's organising go when the sidebar closes for good (its view closed): the session's documents
 * (pages inserted from other PDFs) are closed, and changes still collected are named, as they won't be applied.
 */
export function releaseSidebar(source: SidebarSource): void {
	const held = sidebars.get(source)
	if (!held) return
	sidebars.delete(source)
	const session = held.session
	if (session?.grid.steps.length) new Notice(`Organise pages: the changes collected for ${session.input.file.name} were let go, as its view closed.`)
	held.discard()
}

/**
 * Collects a page-menu action into the sidebar's grid.
 *
 * @param pages - the pages the menu was opened on, as the PDF has them now (1-based)
 * @param scanPages - the scan screen, for `insert-scan`
 * @returns `collected`; `locked` (the PDF waits for its password in the tab); `gone` (the collected changes
 *   deleted every one of those pages already); `cancelled` (an insert given up, or the view moved on to
 *   another PDF before this one was read)
 */
export async function collect(app: App, source: SidebarSource, link: ViewLink, pages: readonly PageNumber[], action: PageAction, scanPages?: () => Promise<Uint8Array | null>): Promise<CollectOutcome> {
	const session = await organiseFor(app, source).current(link)
	// (The view showed another PDF before this one was read: the action was for a PDF no longer there.)
	if (!session) return 'cancelled'
	if (session.input.locked) {
		return 'locked'
	}
	const { grid } = session
	const positions = gridPositions(grid.view.map, pages)
	if (!positions.length) {
		return 'gone'
	}
	grid.selected = positions
	const after = positions[positions.length - 1] + 1
	const before = after <= grid.count ? after : null
	switch (action) {
		case 'turn-left':
			grid.rotate(270)
			break
		case 'turn-right':
			grid.rotate(90)
			break
		case 'duplicate':
			grid.duplicate()
			break
		case 'delete':
			grid.remove()
			break
		case 'insert-blank':
			grid.insertBlank(before)
			break
		case 'insert-pdf':
			return (await session.insertFromPdf(before)) ? 'collected' : 'cancelled'
		case 'insert-scan':
			return scanPages && (await session.insertScan(scanPages, before)) ? 'collected' : 'cancelled'
	}
	return 'collected'
}

/**
 * Collects pages dragged in the Pages tab (or moved with Alt+Up/Down) into the sidebar's grid, as one move.
 *
 * @param pages - the pages moved, as the PDF has them now (1-based)
 * @param place - the page, as the PDF has it now, they go next to, and which side of it (`gridDropAt`)
 * @returns `collected` (the pages moved stay picked in the grid, so Alt+Left/Right there carries on moving
 *   them); `already` (they were where they'd go among changes collected before, which the Pages tab can't show:
 *   picked in the grid, to be seen there); `unchanged` (nothing collected, and they were where they'd go);
 *   `locked`, `gone` and `cancelled` as for `collect`
 */
export async function collectMove(app: App, source: SidebarSource, link: ViewLink, pages: readonly PageNumber[], place: { page: PageNumber; after: boolean }): Promise<CollectOutcome> {
	const session = await organiseFor(app, source).current(link)
	if (!session) return 'cancelled'
	if (session.input.locked) return 'locked'
	const { grid } = session
	const positions = gridPositions(grid.view.map, pages)
	if (!positions.length) return 'gone'
	const steps = grid.steps.length
	grid.move(positions, gridDropAt(grid.view.map, place, grid.count))
	const moved = grid.steps.length !== steps
	if (!moved && !steps) return 'unchanged'
	grid.selected = gridPositions(grid.view.map, pages)
	return moved ? 'collected' : 'already'
}

/** *Extract to a new PDF*: the pages written at once into a new file (asking for the password when needed). */
export async function extract(app: App, link: ViewLink, pages: readonly PageNumber[]): Promise<void> {
	const input = await loadUnlocked(app, link.file, (pdf) => askPassword(app, pdf.file.name, pdf.prompt), { password: link.password ?? undefined })
	if (input) await whileWorking('pages being extracted', () => extractAction(app, input, pages))
}
