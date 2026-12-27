import { Notice, type TFile } from 'obsidian'
import type { LivePresence, SyncEngine } from '@oxidian/sync-client'
import type OxidianPlugin from '../../../main'
import { propertiesWaitOf, refreshLiveViews, type LiveLink, type PropertiesWait } from '../../../shared/live-view'
import { NotSaved } from '../../../shared/not-saved'
import type { SharedSpace } from '../../drawings/presence'
import type { DrawingSession } from '../../drawings/session.svelte'
import { FileProperties, sameAtServer } from '../../sync/own-properties'
import { saysOnlyItsPdf } from '../core/companion'
import type { CompanionStore } from '../store/companion-store.svelte'
import { staysHere } from '../store/on-demand'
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

	→ KEY: the presence follows sync: it's the presence of the engine running now, asked for again when that starts,
	  is replaced (this device stopped syncing and joined again) or, with none yet, connects. A PDF on screen as Obsidian
	  starts is shown before sync has an engine, and asked once it stayed without the others until it was reopened.
	→ KEY: the editor is read-only for someone who may only read: the companion note's level while it's bound, else
	  the PDF's own (the presence's answer).
	→ KEY: what is in hand waits for the properties of all of the PDF's annotations notes (`#propertiesWait`), bound or not: an
	  embed's, one in parts, and one about to be bound are asked about by their files. With none yet nothing waits: the server
	  goes by what a first one would be.
	→ NOTE: only the view is a `LiveHost` (sync binds workspace views); an embed edited in place shares the view's
	  store, so its commits go live while the view is bound, and it joins the presence itself.
*/

/**
 * How long a mark somebody else finished stays shown as its preview until it's here (ms). A PDF's first mark has a way
 * to go: its note is made, sent and fetched, some seconds on a slow connection, and gone meanwhile it looks undone.
 * The one who drew it is told when it hasn't got to the server by then (`PdfLive`).
 */
export const arrivalMs = 10_000

/** @description The PDF's pages as the editor shares them, laid out as they are now (`opened`'s arrangement). */
export function pdfSharedSpace(opened: () => OpenedPdf | null): SharedSpace {
	const arrangement = () => opened()?.arrangement ?? null
	const handoff = new PdfDraftHandoff()
	return {
		kind: pdfKind,
		lingerMs: arrivalMs,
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
		// (Sync can't tell anybody whose a note is that it never gets.)
		keepsMarks: () => {
			const now = opened()
			return !!now && staysHere(now.store.path)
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
	/** The PDF shown, whose presence is asked for; null while none is. */
	#file: TFile | null = null
	/**
	 * Counts what makes an earlier asking stale (another PDF shown, this one let go of, another sync engine), so a
	 * presence that opens after it is closed at once.
	 */
	#asked = 0
	/** The presence is being asked for, or will be again shortly (`presenceRetryMs`). */
	#asking = false
	/** The sync engine the presence was last asked of; null while sync had none. */
	#engine: SyncEngine | null = null
	/** Stops hearing sync start, stop and connect, while a PDF is shown. */
	#unwatchSync: (() => void) | null = null
	/** Sync's link to the companion's main note, while the view is bound (`attach`). */
	#companion: LiveLink | null = null
	/** Whether the server has the properties of the companion's notes that aren't bound. */
	#files = this.#askingAboutFiles()
	/** Stops hearing the store's `liveFile`. */
	#unwatchFile: (() => void) | null = null
	/**
	 * The store of the PDF shown, for the binding: kept until its last changes went live (`closed`), past the moment
	 * the editor let the PDF go, so the binding never sees the note vanish with a change still unsent.
	 */
	#store: CompanionStore | null = null
	/** Tells the person of annotations that reach nobody for a while. (One that can't be written the store tells.) */
	readonly #notSaved = new NotSaved(() => this.#file?.basename ?? 'This PDF', 'changed', async () => {
		this.#companion?.changed()
		await this.#store?.flush()
	})
	/** Stops hearing the store's changes (`#watchFirstMark`). */
	#unwatchMarks: (() => void) | null = null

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
		this.#store = opened.store
		// (Still bound to the note from before: a PDF shown again in the pane, its store new, has the same note.)
		if (this.#companion) opened.store.attachLive(this.#companion)
		this.#unwatchFile?.()
		this.#unwatchFile = opened.store.onLiveFile(() => refreshLiveViews(this.plugin))
		refreshLiveViews(this.plugin)
		this.#file = file
		this.#watchFirstMark(file, opened)
		this.#unwatchSync?.()
		this.#unwatchSync = this.plugin.sync?.onChange(() => this.#syncChanged()) ?? null
		this.#follow()
		this.#askAfresh()
	}

	/** Whether somebody else has the PDF open now. */
	othersHere(): boolean {
		return (this.#presence?.awareness.getStates().size ?? 0) > 1
	}

	/**
	 * Marks for a PDF with no annotations note yet, made with others here: `arrivalMs` later the note has to be with the
	 * server, for what the others were shown of them ends then. When it isn't, the person is told, once. Said only while
	 * sync is connected: without a connection its own status says so, and the others don't see this person either.
	 */
	#watchFirstMark(file: TFile, { store, source }: OpenedPdf): void {
		this.#unwatchMarks?.()
		const sent = () => this.plugin.sync?.engine?.fileIdOf(store.path) != null
		let waiting = false
		this.#unwatchMarks = store.subscribe(({ annotations }) => {
			if (waiting || !annotations.length || sent() || !this.othersHere()) return
			waiting = true
			this.#later(() => {
				if (this.#store !== store || sent() || !this.plugin.sync?.engine?.connected) return void (waiting = false)
				source.say(`The others don’t have your marks in “${file.name}” yet. They’re kept on this device, and go to the others as soon as sync can send them.`)
			}, arrivalMs)
		})
	}

	/**
	 * Sync started, stopped, connected or did something else. With another engine than the presence was asked of (or
	 * none), it's asked for afresh; with the same one, only when there is none and nothing is asking any more: once,
	 * for a PDF sync has got to know since the retries ended, or was let see again.
	 */
	#syncChanged(): void {
		if ((this.plugin.sync?.engine ?? null) !== this.#engine) this.#askAfresh()
		else if (!this.#presence && !this.#asking) this.#openPresence(this.#asked, presenceRetries)
	}

	/** Asks the engine there is now for the PDF's presence, letting go of any from before. */
	#askAfresh(): void {
		this.#dropPresence()
		this.#files = this.#askingAboutFiles()
		this.#openPresence(this.#asked, 0)
	}

	/** Lets go of the presence, the one being asked for included. */
	#dropPresence(): void {
		this.#asked++
		this.#asking = false
		this.#presence?.close()
		this.#presence = null
		this.#follow()
	}

	/**
	 * Opens the PDF's presence, when sync has an engine; a PDF sync doesn't know yet (new, or its upload still
	 * queued) is asked for again every `presenceRetryMs`, while it's shown.
	 */
	#openPresence(asked: number, tries: number): void {
		const file = this.#file
		if (!file || asked !== this.#asked) return
		const engine = (this.#engine = this.plugin.sync?.engine ?? null)
		if (!engine) return
		this.#asking = true
		engine.openPresence(file.path).then(
			(presence) => {
				if (asked !== this.#asked) return presence?.close()
				if (!presence) {
					if (tries < presenceRetries) this.#later(() => this.#openPresence(asked, tries + 1), presenceRetryMs)
					else this.#asking = false
					return
				}
				this.#asking = false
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
			(error: unknown) => {
				if (asked === this.#asked) this.#asking = false
				console.error(`[Oxidian] PDFs: the others in ${file.path} can’t be shown`, error)
			}
		)
	}

	/**
	 * The PDF is being let go of (the editor no longer shows it): its presence closes, so the others stop seeing
	 * this person in it, and its store's last changes are saved and sent before the binding is told the note went.
	 */
	async closed(): Promise<void> {
		const name = this.#file?.basename
		this.#unwatchFile?.()
		this.#unwatchFile = null
		this.#unwatchMarks?.()
		this.#unwatchMarks = null
		this.#unwatchSync?.()
		this.#unwatchSync = null
		this.#file = null
		this.#dropPresence()
		const store = this.#store
		store?.setReader(this, false)
		if (store) {
			await store.flush()
			// (The save told the binding, which sends in a microtask: after it, while the note is still ours.)
			await Promise.resolve()
			if (this.#notSaved.unsent && store.unsent) new Notice(`Oxidian: “${name ?? 'This PDF'}” couldn’t be saved as it closed, so your latest changes aren’t in the note.`, 0)
			this.#notSaved.end()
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

	liveUnread(): boolean {
		return this.#store?.liveUnread() ?? false
	}

	liveFailing(failing: boolean): void {
		this.#store?.liveFailing(failing)
		// (Someone who may only read has nothing to save.)
		this.#notSaved.tell('live', failing && !this.#companion?.readOnly)
	}

	liveAttach(link: LiveLink | null): void {
		const was = this.#companion
		this.#companion = link
		if (!link) this.#notSaved.end()
		this.#store?.attachLive(link, was)
		this.#follow()
	}

	#askingAboutFiles(): FileProperties {
		return new FileProperties((paths) => (this.plugin.sync?.engine ? sameAtServer(this.plugin.sync.engine, paths) : null))
	}

	/** What the properties of the companion's notes wait for, whichever does (`LiveLink.propertiesWait`). */
	#propertiesWait(): PropertiesWait {
		const { link, unbound } = this.#store?.notes ?? { link: null, unbound: [] }
		// (Another pane may have the main note bound, with the same store.)
		const bound = this.#companion ?? link
		const waits = bound && propertiesWaitOf(bound)
		if (waits) return waits
		if (this.#store?.unread) return 'unread'
		const sent = unbound.filter((note) => {
			// (Made just now, and nothing said in it yet: it is what the server goes by until it has it.)
			const isFirst = !staysHere(note.path) && saysOnlyItsPdf(note.text) && this.plugin.sync?.engine?.fileIdOf(note.path) === null
			if (isFirst) this.#files.settle(note)
			return !isFirst
		})
		return this.#files.waits(sent) ? 'unsent' : null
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
		if (presence) link = { changed: () => this.#companion?.changed(), awareness: presence.awareness, readOnly: companion ? companion.readOnly : presence.level === 'read', propertiesWait: () => this.#propertiesWait() }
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
