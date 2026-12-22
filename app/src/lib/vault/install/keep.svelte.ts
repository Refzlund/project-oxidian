/*
	"Choose what to keep" (Kotlin vault/install/KeepTree.kt and InstallFlow.kt): the levels of the vault's tree opened so
	far, the search, and the choices, which go straight to the native install state (`install.state.keep`).
*/

import { call, failureText } from '../../native'
import type { KeepEntry, KeepMode } from '../../native/contract'
import { install } from './install.svelte'
import { type KeepRow, visibleRows } from './keep-tree'

/** The screen's state. */
class KeepScreen {
	/** Each loaded level's entries, by folder path ('' for the top). */
	levels = $state.raw<Record<string, KeepEntry[]>>({})
	/** The folders open now. */
	open = $state.raw<ReadonlySet<string>>(new Set())
	/** The search typed; empty: the tree. */
	query = $state('')
	/** The search's entries; null without a search. */
	found = $state.raw<KeepEntry[] | null>(null)
	/** More entries match than were listed: the search should be narrowed. */
	more = $state(false)
	/** The last failure, in the native side's words. */
	error = $state<string | null>(null)

	/** The rows the tree shows now. */
	readonly rows: KeepRow[] = $derived(visibleRows(this.levels, this.open))

	/** @description Loads (or reloads) one level of the tree. */
	private async load(folder: string) {
		const { entries } = await call('installTree', { folder })
		this.levels = { ...this.levels, [folder]: entries }
	}

	/** @description Runs a step, showing its failure in the native side's words. */
	private async step(what: string, action: () => Promise<void>) {
		this.error = null
		try {
			await action()
		} catch (e) {
			// REPORT: said on screen; the person can try again.
			console.error(`[oxidian-companion] ${what} failed`, e)
			this.error = failureText(e)
		}
	}

	/** @description The top level, afresh (the screen opened). */
	start(): Promise<void> {
		this.levels = {}
		this.open = new Set()
		this.query = ''
		this.found = null
		return this.step('listing the vault', () => this.load(''))
	}

	/** @description Opens or closes a folder (its level is read the first time). */
	toggle(folder: string): Promise<void> {
		const next = new Set(this.open)
		if (next.has(folder)) {
			next.delete(folder)
			this.open = next
			return Promise.resolve()
		}
		next.add(folder)
		this.open = next
		if (this.levels[folder]) return Promise.resolve()
		return this.step('opening a folder', () => this.load(folder))
	}

	/** @description Searches the vault by name; an empty search shows the tree again. */
	search(query: string): Promise<void> {
		this.query = query
		if (!query.trim()) {
			this.found = null
			this.more = false
			return Promise.resolve()
		}
		return this.step('searching the vault', async () => {
			const answer = await call('installTree', { query })
			// Only the latest search's answer counts.
			if (this.query !== query) return
			this.found = answer.entries
			this.more = answer.more
		})
	}

	/**
	 * @description Chooses what this phone keeps of a folder or file. Every level shown is read again: what its rows
	 * inherit may have changed.
	 */
	choose(path: string, mode: KeepMode): Promise<void> {
		return this.step('choosing what to keep', async () => {
			install.state = await call('installKeep', { path, mode })
			await Promise.all(Object.keys(this.levels).map((folder) => this.load(folder)))
			if (this.query.trim()) await this.search(this.query)
		})
	}

	/** @description "Keep everything": every choice goes. */
	everything(): Promise<void> {
		return this.step('keeping everything', async () => {
			for (const choice of install.state?.keep ?? []) install.state = await call('installKeep', { path: choice.path })
			await Promise.all(Object.keys(this.levels).map((folder) => this.load(folder)))
			if (this.query.trim()) await this.search(this.query)
		})
	}

	/** @description Days unused before "On demand" files go back to placeholders (null: Oxidian's default). */
	quietDays(days: number | null): Promise<void> {
		return this.step('setting the quiet period', async () => {
			install.state = await call('installQuietDays', days === null ? {} : { days })
		})
	}
}

/** The one "Choose what to keep" screen state. */
export const keep = new KeepScreen()
