/*
	──────────────────────────────
	   Organising in the sidebar
	──────────────────────────────
	The PDF view's sidebar organises pages (design → Changing the original): its *Organise pages* tab
	widens into the grid, and the Pages tab's page menu (turn, duplicate, delete, insert) collects its
	change into the same grid and shows the tab, where *Apply* or *Save as new PDF* writes them all.
	*Extract to a new PDF* writes its pages at once, since it leaves the PDF as it is.

	→ KEY: one `SidebarOrganise` per sidebar (per view), holding the session for the PDF the view shows.
	  Page numbers from the Pages tab are the PDF's on disk; the grid's positions move as changes are
	  collected, so menu actions translate them (`gridPositions`).
	→ KEY: a session follows its file: when the PDF changed on disk (after *Apply*, or a sync) and nothing
	  is collected, the next use reads it again. With changes collected it is kept, and *Apply* refuses
	  (`replaceInPlace`) rather than overwrite the newer file.
	→ GOTCHA: this module reaches the writers (through the session); `sidebar-organise.ts` loads it with
	  `import()` the first time the tab or a menu item is used. The tab's panel is mounted by
	  `organise-panel.ts`, so this module holds no Svelte components.
*/

import type { App, TFile } from 'obsidian'
import type { PageNumber } from '../core/types'
import type { SidebarSource } from '../view/sidebar/source'
import { extractAction } from './actions'
import { gridPositions } from './organise-plan'
import { OrganiseSession } from './organise-session.svelte'
import { askPassword } from './pick'
import { loadInput, loadUnlocked } from './session.svelte'

/** The PDF a view shows and the password it opened it with, as the sidebar's tab and menu need them. */
export interface ViewLink {
	file: TFile
	password: string | null
	/** On a phone: the scan screen uses the camera through the file picker. */
	phone: boolean
}

/** What came of a page-menu action (see `collect`). */
export type CollectOutcome = 'collected' | 'locked' | 'gone' | 'cancelled'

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
	#loading: Promise<OrganiseSession> | null = null

	constructor(readonly app: App) {}

	/**
	 * The session for the PDF the view shows: the one held, unless its file changed on disk and nothing is
	 * collected, or it is another file.
	 */
	current(link: ViewLink): Promise<OrganiseSession> {
		const stamp = `${link.file.path}:${link.file.stat.mtime}:${link.file.stat.size}`
		const held = this.session
		const samePdf = held?.input.file.path === link.file.path
		if (held && samePdf && (stamp === this.#stamp || held.grid.steps.length)) return Promise.resolve(held)
		this.#loading ??= this.#read(link, stamp).finally(() => (this.#loading = null))
		return this.#loading
	}

	async #read(link: ViewLink, stamp: string): Promise<OrganiseSession> {
		try {
			const input = await loadInput(this.app, link.file, link.password ?? undefined)
			this.session?.close()
			this.session = new OrganiseSession(this.app, input)
			this.#stamp = stamp
			this.error = ''
			return this.session
		} catch (error) {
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
 * Collects a page-menu action into the sidebar's grid.
 *
 * @param pages - the pages the menu was opened on, as the PDF has them now (1-based)
 * @param scanPages - the scan screen, for `insert-scan`
 * @returns `collected`; `locked` (the PDF waits for its password in the tab); `gone` (the collected changes
 *   deleted every one of those pages already); `cancelled` (an insert given up)
 */
export async function collect(app: App, source: SidebarSource, link: ViewLink, pages: readonly PageNumber[], action: PageAction, scanPages?: () => Promise<Uint8Array | null>): Promise<CollectOutcome> {
	const session = await organiseFor(app, source).current(link)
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

/** *Extract to a new PDF*: the pages written at once into a new file (asking for the password when needed). */
export async function extract(app: App, link: ViewLink, pages: readonly PageNumber[]): Promise<void> {
	const input = await loadUnlocked(app, link.file, (pdf) => askPassword(app, pdf.file.name, pdf.prompt), { password: link.password ?? undefined })
	if (input) await extractAction(app, input, pages)
}
