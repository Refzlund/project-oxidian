import type { TFile } from 'obsidian'
import type { LivePresence } from '@oxidian/sync-client'
import type OxidianPlugin from '../../../main'
import { refreshLiveViews, type LiveLink } from '../../../shared/live-view'
import type { SharedSpace } from '../../drawings/presence'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { CompanionStore } from '../store/companion-store.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'
import { PdfDraftHandoff, showPeerDrafts } from './peer-drafts'
import { elementsIn, elementsOut, pdfKind, pointIn, pointOut } from './shared-space'

/*
	──────────────────────────────
	   A PDF, live with the others
	──────────────────────────────
	Two things, kept apart because they have different lifetimes:
	- PRESENCE (pointers, selections, what's in hand): the PDF file's own presence (`SyncEngine.openPresence`), an
	  awareness with no document, so it's there from the moment the PDF opens, whether or not it has a companion
	  note, in one note or in parts. The editor sends and plays it back through `DrawingHost.shared`, in each page's
	  space (`shared-space.ts`). A server from before the next release never answers it: the companion note's
	  awareness is used then, while the note is bound.
	- COMMITS: the PDF view is sync's `LiveHost` for its companion's main note (`CompanionStore.liveFile`), so a
	  finished annotation reaches the others in about one network trip, not after the 1.5 s save and a file sync.

	→ KEY: the editor is read-only for someone who may only read: the companion note's level while it's bound, else
	  the PDF's own (the presence's answer).
	→ NOTE: only the view is a `LiveHost` (sync binds workspace views); an embed edited in place shares the view's
	  store, so its commits go live while the view is bound, and it joins the presence itself.
*/

/** @description The PDF's pages as the editor shares them, laid out as they are now (`opened`'s arrangement). */
export function pdfSharedSpace(opened: () => OpenedPdf | null): SharedSpace {
	const arrangement = () => opened()?.arrangement ?? null
	const handoff = new PdfDraftHandoff()
	return {
		kind: pdfKind,
		pointOut: (p) => {
			const now = arrangement()
			return now ? pointOut(now, p) : null
		},
		pointIn: (values) => {
			const now = arrangement()
			return now ? pointIn(now, values) : null
		},
		elementsOut: (elements) => {
			const now = arrangement()
			return now ? elementsOut(now, elements) : []
		},
		elementsIn: (sent) => {
			const now = arrangement()
			return now ? elementsIn(now, sent) : null
		},
		// The others' PDF tools in hand (an area being dragged, text being selected to mark): on the pages.
		drafts: (frames, settle) => {
			const now = opened()
			if (!now) return
			showPeerDrafts(frames, settle, now.arrangement, now.store.companion.annotations, handoff, (marks) => now.layer.setPeerMarks(marks))
		}
	}
}

/** How often, and how many times, a PDF sync doesn't know yet is asked for its presence again (about 5 minutes). */
const presenceRetryMs = 3000
const presenceRetries = 100

/** One editor's live side (`PdfEditor`): its presence, and for the view, its companion note's binding. */
export class PdfLive {
	/** The PDF's own presence, while a PDF is shown; null before, or without sync. */
	#presence: LivePresence | null = null
	/** Counts PDFs shown, so a presence that opens after the next was shown is closed at once. */
	#shown = 0
	/** Sync's link to the companion's main note, while the view is bound (`attach`). */
	#companion: LiveLink | null = null
	/** Stops hearing the store's `liveFile`. */
	#unwatchFile: (() => void) | null = null
	/**
	 * The store of the PDF shown, for the binding: kept until its last changes went live (`closed`), past the moment
	 * the editor let the PDF go, so the binding never sees the note vanish with a change still unsent.
	 */
	#store: CompanionStore | null = null

	/**
	 * @param later - calls `fn` in `ms` (tests pass their own); returns nothing, as the retry it times checks
	 *   whether the PDF is still shown when it runs
	 */
	constructor(
		private plugin: OxidianPlugin,
		private session: DrawingSession,
		private readonly later: (fn: () => void, ms: number) => void = (fn, ms) => void window.setTimeout(fn, ms)
	) {}

	#later(fn: () => void, ms: number): void {
		this.later(fn, ms)
	}

	/** A PDF is shown (its store is ready): its presence opens, and the view is bound once its note can be. */
	shown(file: TFile, opened: OpenedPdf): void {
		const shown = ++this.#shown
		this.#store = opened.store
		// (Still bound to the note from before: a PDF shown again in the pane, its store new, has the same note.)
		if (this.#companion) opened.store.attachLive(this.#companion)
		this.#unwatchFile?.()
		this.#unwatchFile = opened.store.onLiveFile(() => refreshLiveViews(this.plugin))
		refreshLiveViews(this.plugin)
		this.#follow()
		this.#openPresence(file, shown, 0)
	}

	/**
	 * Opens the PDF's presence; a PDF sync doesn't know yet (new, or its upload still queued) is asked for again
	 * every `presenceRetryMs`, while it's shown.
	 */
	#openPresence(file: TFile, shown: number, tries: number): void {
		const engine = this.plugin.sync?.engine
		if (!engine || shown !== this.#shown) return
		engine.openPresence(file.path).then(
			(presence) => {
				if (!presence) {
					if (tries < presenceRetries) this.#later(() => this.#openPresence(file, shown, tries + 1), presenceRetryMs)
					return
				}
				if (shown !== this.#shown) return presence.close()
				this.#presence = presence
				presence.onAnswer(() => this.#follow())
				presence.onClosed(() => {
					if (this.#presence !== presence) return
					this.#presence = null
					presence.close()
					this.#follow()
				})
				this.#follow()
			},
			// REPORT: the PDF is shown and its annotations still sync; only the others' pointers are missing.
			(error: unknown) => console.error(`[Oxidian] PDFs: the others in ${file.path} can’t be shown`, error)
		)
	}

	/**
	 * The PDF is being let go of (the editor no longer shows it): its presence closes, so the others stop seeing
	 * this person in it, and its store's last changes are saved and sent before the binding is told the note went.
	 */
	async closed(): Promise<void> {
		this.#shown++
		this.#unwatchFile?.()
		this.#unwatchFile = null
		this.#presence?.close()
		this.#presence = null
		this.#follow()
		const store = this.#store
		store?.setReader(this, false)
		if (store) {
			await store.flush()
			// (The save told the binding, which sends in a microtask: after it, while the note is still ours.)
			await Promise.resolve()
			if (this.#companion) store.attachLive(null, this.#companion)
			if (this.#store === store) this.#store = null
		}
		refreshLiveViews(this.plugin)
	}

	/* ── The view's binding (`LiveHost`, through `PdfView`) ── */

	liveFile(): string | null {
		return this.#store?.liveFile() ?? null
	}

	liveText(): string {
		return this.#store?.liveText() ?? ''
	}

	liveIncoming(text: string): boolean {
		return this.#store?.liveIncoming(text) ?? false
	}

	liveSent(text: string): void {
		this.#store?.liveSent(text)
	}

	liveAttach(link: LiveLink | null): void {
		const was = this.#companion
		this.#companion = link
		this.#store?.attachLive(link, was)
		this.#follow()
	}

	/**
	 * The editor's link to the others (`DrawingSession.live`): the PDF's presence once the server answered it, else
	 * the companion note's while it's bound, else none. Its `readOnly` is the companion note's level while bound,
	 * else the PDF's.
	 */
	#follow(): void {
		const presence = this.#presence?.answered ? this.#presence : null
		const companion = this.#companion
		let link: LiveLink | null = null
		if (presence) link = { changed: () => this.#companion?.changed(), awareness: presence.awareness, readOnly: companion ? companion.readOnly : presence.level === 'read' }
		else if (companion) link = companion
		// The store refuses changes too (the pop-up, the sidebar, the PDF's tools: not only the editor), while it
		// isn't bound: bound, the note's own level is the store's (`CompanionStore.reader`).
		this.#store?.setReader(this, !companion && presence?.level === 'read')
		const now = this.session.live
		// (A new link only when something in it changed: the editor starts its presence again on every new one.)
		if (now === link || (now && link && now.awareness === link.awareness && now.readOnly === link.readOnly)) return
		this.session.live = link
	}
}
