/*
	──────────────────────────────
	       On demand in Obsidian
	──────────────────────────────
	Wires the engine's placeholders (selective sync, wave 2) to Obsidian: a placeholder downloads when it's opened
	in a tab, or embedded in a note that is; files used are marked so their quiet period starts again; once an hour
	files unused for the quiet period go back to placeholders; and placeholders are marked in the file explorer.

	→ A note opened in an editor also downloads through `SyncEngine.openNote` (the editor binding). Doing it here as
	  well covers reading view, PDFs and images, which never open a note.
	→ GOTCHA: the marks key on `data-path` in the core file explorer and Notebook Navigator; other file lists don't
	  show them.
*/

import { Notice, TFile, getLinkpath, type App } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { SyncController } from './index'
import { downloadedNotice, marksCss, notDownloaded } from './on-demand-words'
import { whileWorking } from '../../shared/held-work'

/** How often files unused for the quiet period are cleared. */
const CLEAR_EVERY_MS = 60 * 60_000
/** How long after a change the marks are drawn again. */
const MARKS_DELAY_MS = 1000

export class OnDemand {
	private styleEl: HTMLStyleElement | null = null
	private timer: number | null = null
	private lastCss = ''

	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly sync: SyncController
	) {}

	private get app(): App {
		return this.plugin.app
	}

	register(): void {
		const { plugin, app } = this
		this.styleEl = document.head.createEl('style', { attr: { id: 'oxidian-on-demand-marks' } })
		plugin.register(() => this.styleEl?.remove())

		plugin.registerEvent(app.workspace.on('file-open', (file) => void this.opened(file)))
		// An opened note's embeds are known once Obsidian has read it, which for a note just downloaded is later.
		plugin.registerEvent(
			app.metadataCache.on('changed', (file) => {
				if (file.path === app.workspace.getActiveFile()?.path) void this.embedsOf(file)
			})
		)
		const later = () => this.marksSoon()
		for (const name of ['create', 'delete', 'rename', 'modify'] as const) plugin.registerEvent(app.vault.on(name as 'create', later))
		this.sync.onChange(later)
		plugin.registerInterval(window.setInterval(() => void this.clearIdle(), CLEAR_EVERY_MS))
		app.workspace.onLayoutReady(later)
	}

	/** A file opened in a tab: downloaded if it's a placeholder, and marked used (with what it embeds). */
	private async opened(file: TFile | null): Promise<void> {
		const engine = this.sync.engine
		if (!engine || !file) return
		await this.use(file.path)
		await this.embedsOf(file)
		this.marksSoon()
	}

	/** Downloads and marks used every file a note embeds (images, PDFs, other notes). */
	private async embedsOf(file: TFile): Promise<void> {
		const embeds = this.app.metadataCache.getFileCache(file)?.embeds ?? []
		const targets = new Set<string>()
		for (const embed of embeds) {
			const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(embed.link), file.path)
			if (dest instanceof TFile && dest.path !== file.path) targets.add(dest.path)
		}
		for (const path of targets) await this.use(path)
		if (targets.size) this.marksSoon()
	}

	/** Downloads one file if it's a placeholder (saying so when it can't), and starts its quiet period again. */
	private async use(path: string): Promise<void> {
		const engine = this.sync.engine
		if (!engine) return
		if (engine.placeholderOf(path) && !(await engine.downloadNow(path))) new Notice(notDownloaded(path))
		await engine.markUsed(path)
	}

	/** "Download now" for a file or folder: every placeholder under it comes down. */
	downloadAll(path: string): Promise<void> {
		return whileWorking('files being downloaded', () => this.downloadEach(path))
	}

	private async downloadEach(path: string): Promise<void> {
		const engine = this.sync.engine
		if (!engine) return
		let done = 0
		let failed = 0
		for (const p of engine.placeholdersIn(path)) {
			if (await engine.downloadNow(p)) {
				done++
				await engine.markUsed(p)
			} else failed++
		}
		new Notice(downloadedNotice(path, done, failed))
		this.marksSoon()
	}

	private async clearIdle(): Promise<void> {
		const engine = this.sync.engine
		if (!engine) return
		if (await engine.clearIdle()) this.marksSoon()
	}

	private marksSoon(): void {
		if (this.timer !== null) window.clearTimeout(this.timer)
		this.timer = window.setTimeout(() => {
			this.timer = null
			this.drawMarks()
		}, MARKS_DELAY_MS)
	}

	private drawMarks(): void {
		const css = marksCss(this.sync.engine?.placeholders() ?? [])
		if (css === this.lastCss || !this.styleEl) return
		this.lastCss = css
		this.styleEl.textContent = css
	}
}
