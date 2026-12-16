import type { PdfSettings, PdfThemeMode } from '../../../settings/settings'
import type { CompanionStore } from '../store/companion-store.svelte'
import { chosenLook, pageMode, type PdfViewMemory } from './view-memory'

/*
	──────────────────────────────
	   A PDF view's page look
	──────────────────────────────
	How a PDF view decides, keeps and follows its pages' look (Original, Theme colours, Sepia): the PDF's own
	(its companion note's `look`, on every device; else this device's while the PDF has no note), else the
	setting for the theme in use. The view hands it what it reads and does (`PageLookHost`); the display menu
	chooses through `choose`, and the view's store subscription calls `follow`.

	→ KEY: a choice the note refuses (read-only, waiting for its PDF, a placeholder of sync's) is said, as every
	  refused annotation write is, and changes nothing: the look shown stays the look stored.
	→ NOTE: this device's choice moves into the note the first time one is made, by whatever write makes it
	  (`CompanionSource.deviceChoices`, the store's `withDeviceChoices`).
*/

/** What of the companion store the look reads and writes. */
export type LookStore = Pick<CompanionStore, 'exists' | 'companion' | 'change'>

/** What the page look reads and does in its view. */
export interface PageLookHost {
	/** The open PDF's companion store; null while none is open. */
	store(): LookStore | null
	/** What the look's changes are made with (`CompanionStore.change`'s origin: the view's opened PDF). */
	origin(): unknown
	/** This device's memory of the PDF; null while it has none. */
	memory(): Pick<PdfViewMemory, 'mode'> | null
	/** Keeps this device's choice for the PDF; undefined drops it. */
	remember(mode: PdfThemeMode | undefined): void
	settings(): Pick<PdfSettings, 'darkMode' | 'lightMode'>
	/** Whether the theme in use is dark. */
	dark(): boolean
	/** The look the pages are shown in now; null while no pages are. */
	shown(): PdfThemeMode | null
	/** Shows the pages in the look (`mode`) again. */
	show(): void
	/** Says a change was refused (the note can't be changed now). */
	refused(): void
}

export class PageLook {
	constructor(private host: PageLookHost) {}

	/** The PDF's own look: its companion note's, else this device's; undefined when it follows the setting. */
	own(): PdfThemeMode | undefined {
		return chosenLook(this.host.store()?.companion.header, this.host.memory())
	}

	/** The look the pages show in: the PDF's own, else the setting's for the theme in use. */
	mode(): PdfThemeMode {
		return pageMode(this.host.settings(), this.host.dark(), this.own())
	}

	/** The setting's look for the theme in use: what the PDF shows without a look of its own. */
	setting(): PdfThemeMode {
		return pageMode(this.host.settings(), this.host.dark(), undefined)
	}

	/**
	 * Chooses the PDF's look: kept in its companion note once there is one, else on this device. A choice the note
	 * refuses is said and changes nothing.
	 * @param mode - null follows the setting again: the note's look and this device's are both dropped
	 * @returns whether the choice was taken
	 */
	choose(mode: PdfThemeMode | null): boolean {
		const store = this.host.store()
		if (mode === null) {
			if (store?.exists && store.companion.header.look !== undefined) {
				const dropped = store.change((c) => {
					const { look: _dropped, ...header } = c.header
					return { ...c, header }
				}, this.host.origin())
				if (!dropped) return this.#refused()
			}
			if (this.host.memory()?.mode !== undefined) this.host.remember(undefined)
		} else if (store?.exists) {
			if (!store.change((c) => ({ ...c, header: { ...c.header, look: mode } }), this.host.origin())) return this.#refused()
		} else this.host.remember(mode)
		this.host.show()
		return true
	}

	/** Shows the pages in the PDF's look again when it changed: its note was read, or another device chose one. */
	follow(): void {
		const shown = this.host.shown()
		if (shown !== null && shown !== this.mode()) this.host.show()
	}

	#refused(): false {
		this.host.refused()
		return false
	}
}
