import type { App, View } from 'obsidian'
import { LiveText, PUT_OVER, type LiveNote, type SyncEngine } from '@oxidian/sync-client'
import { isLiveHost, type LiveHost, type LiveLink } from '../../shared/live-view'
import { hasHere, lastHere } from '../../shared/disk-seen'
import { reported } from '../../shared/reported'
import { OwnProperties } from './own-properties'

/** One view bound to its note. */
interface Bound {
	path: string
	live: LiveText
	/**
	 * What Obsidian last saved from it, or loaded into it, as it was bound or as of the file's last change (see
	 * `fileSaved`). Never known of a PDF's note, which its view writes itself.
	 */
	saved?: string
	/**
	 * The latest texts the views of the note here and its document had (`printOf` each), oldest first, while `saved` isn't
	 * known: a save of a view's own holds one of them. Shared by every pane of the note.
	 */
	texts: Set<number>
	/** The note's awareness: shared by every pane of the note on this device. */
	awareness: LiveLink['awareness']
	/** Whether the server has the note's properties as this device has them. */
	properties: OwnProperties
	/** Hands the view its link again (what it advertises in the awareness, said again). */
	relink: () => void
}

/** How many of a note's latest texts are known (`Bound.texts`). An older one in its file is taken for another program's. */
const KEPT_TEXTS = 1000

/** A text's fingerprint: 53 bits (cyrb53). One of a few hundred thousand characters takes about a millisecond. */
function printOf(text: string): number {
	let [a, b] = [0xdeadbeef, 0x41c6ce57]
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		a = Math.imul(a ^ code, 2654435761)
		b = Math.imul(b ^ code, 1597334677)
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
	return 4294967296 * (2097151 & b) + (a >>> 0)
}

/** Asks a view for something. An error it throws is reported, and stops neither its note's letting go nor another view's binding. */
const asked = <T>(view: () => T): T | undefined => reported('Sync: a view of a note failed as the note was opened or let go.', view)

/** What Obsidian last saved from a view, or loaded into it, while it shows the note at `path` (undefined: it can't say). */
function lastSaved(host: LiveHost, path: string): string | undefined {
	const saved = (host as unknown as { lastSavedData?: string | null }).lastSavedData
	return host.liveFile() === path && typeof saved === 'string' ? saved : undefined
}

/**
 * Binds every open view that shows a note as something other than text (spreadsheets, drawings: `LiveHost`) to
 * the note's live document, as `EditorBindings` does for Markdown editors. Their changes then reach everyone with
 * the note open as they happen, and other people's reach them, merged by the view itself.
 *
 * → KEY: letting a note go follows the editor binding's rule. Only a view that LEFT the note (it shows another, or
 *   closed) closes it, which writes the document over the view's own last save (another program's is merged; the save of
 *   a view that can't say is known by the texts it had, `Bound.texts`). A view still on it releases it, and so does an
 *   opening the view never fed: the file is merged as any save, so a save the view makes is never overwritten by a queued
 *   write.
 *   Merged against the file's last text that is in the note, whichever pane saved it (`disk-seen.ts`), or for a view that says
 *   nothing there, against what Obsidian last saved from it (`lastSavedData`), so an older save isn't taken for an edit
 *   (undoing a later change, or clashing with an edit taken in since).
 * → KEY: a renamed note keeps its view bound and syncing (`fileRenamed`): it never left the note. The view is told
 *   (`liveRenamed`), as one Obsidian is closing gets no `onRename` of its own.
 * → KEY: a view letting its note go while it waits for something it must take in first (a spreadsheet holding its
 *   sends for a change another device asked for) stays bound until it did (`liveSettling`): Obsidian waits for it
 *   too, before its last save. Only sync stopping, or the note closed under it, lets go at once.
 */
export class ViewBindings {
	private readonly bound = new Map<LiveHost, Bound>()
	/** Views that left their note, while Obsidian may still be making its last save of it (see `fileSaved`). */
	private readonly leaving = new Map<LiveHost, Bound>()
	private readonly retries = new Map<string, number>()
	/** The refresh under way, if any: refreshes run one at a time. */
	private running: Promise<void> | null = null
	/** Something asked for a refresh while one was under way (or a view moved on mid-bind): run once more. */
	private again = false

	constructor(
		private readonly app: App,
		private readonly engine: () => SyncEngine | null
	) {}

	/**
	 * Matches bindings to what's open now: binds views that loaded a note, lets go of ones that left it.
	 *
	 * → GOTCHA: binding waits for the server ("opened", up to a few seconds). Two refreshes overlapping then
	 *   each act on what they saw before the wait: one let go of a view the other had just bound, or a view
	 *   that moved to another note mid-bind stayed unbound. So refreshes run one at a time, and one asked for
	 *   meanwhile runs again after, against what's open then.
	 * → KEY: letting go waits for nothing. A view that moved on is let go of at once, though a refresh is under way (another
	 *   note's opening can take as long as its download): its link is to the note it left.
	 */
	refresh(): Promise<void> {
		if (this.running) {
			this.again = true
			this.letGoOfLeft()
			return this.running
		}
		const run = async () => {
			try {
				do {
					this.again = false
					await this.pass()
				} while (this.again)
			} finally {
				this.running = null
			}
		}
		this.running = run()
		return this.running
	}

	/** Every open view that can be bound live, in any window. */
	private hosts(): LiveHost[] {
		const hosts: LiveHost[] = []
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view: View = leaf.view
			if (isLiveHost(view)) hosts.push(view)
		})
		return hosts
	}

	/** One look at what's open: binds, then (after the waits, from what's open then) lets go. */
	private async pass(): Promise<void> {
		// (First: binding one waits, and the ones after it in the list would wait with it.)
		this.letGoOfLeft()
		const engine = this.engine()
		for (const host of this.hosts()) {
			const path = host.liveFile()
			const current = this.bound.get(host)
			if (current && current.path !== path) this.unbind(host, true)
			if (!path || current?.path === path || !engine) continue
			await this.bind(engine, host, path)
		}
		this.letGoOfLeft()
	}

	/** Lets go of every view that shows another note than it is bound to, or is closed. */
	private letGoOfLeft(): void {
		const open = new Set(this.hosts())
		for (const [host, bound] of [...this.bound]) if (!open.has(host) || host.liveFile() !== bound.path) this.unbind(host, true)
	}

	private async bind(engine: SyncEngine, host: LiveHost, path: string): Promise<void> {
		const note = await engine.openNote(path)
		if (!note) {
			// Not synced yet (a brand-new spreadsheet, a rename still queued): look again shortly, a few times.
			const tries = (this.retries.get(path) ?? 0) + 1
			this.retries.set(path, tries)
			if (tries <= 10) window.setTimeout(() => void this.refresh(), 1000)
			return
		}
		// The view moved to another note (or closed) while this one was being opened: that one is bound next. This
		// opening was never fed, so it's released, never written over the file.
		if (host.liveFile() !== path) {
			note.release()
			this.again = true
			return
		}
		this.retries.delete(path)
		// (One that can't be bound: its opening was never fed, so it's released, and the other views are bound all the same.)
		if (asked(() => (this.attach(host, path, note), true)) || this.bound.has(host)) return
		note.release()
		asked(() => host.liveAttach(null))
	}

	private attach(host: LiveHost, path: string, note: LiveNote): void {
		let live: LiveText | null = null
		// (`data`: the note's text as the view has it, though what it shows may not be written into that yet. It never waits to
		// write the properties there: only its own block.)
		const inView = () => (host as unknown as { data?: string }).data ?? host.liveText()
		const properties = new OwnProperties(note, inView, (key, sv) => this.engine()?.api?.noteState(key, sv) ?? null)
		/** A link as the note is now: `readOnly` is fixed in it, so a view watching its link sees a change. */
		const link = (): LiveLink => ({
			changed: () => live?.changed(),
			awareness: note.awareness,
			readOnly: note.level === 'read',
			fileId: note.fileId,
			mayTakeIn: async (text, had) => (await this.engine()?.mayTakeIn(note.fileId, text, had)) ?? true,
			mark: () => live?.mark() ?? null,
			covers: (mark) => live?.covers(mark) ?? null,
			// (Not connected, nobody gets what is in hand, so none of it is kept for them: it is read afresh after.)
			propertiesWait: () => (note.answered === false ? 'unsent' : host.liveUnread?.() ? 'unread' : properties.waits() ? 'unsent' : null)
		})
		// Bound first, so the view merges what the document has as a live change, not a disk one.
		host.liveAttach(link())
		// (Structural changes go beside the text only for a view that makes them: `liveOps`.)
		const ops = host.liveOps ? { ops: () => host.liveOps!() } : {}
		const held = host.liveHeld ? { held: () => host.liveHeld!() } : {}
		const momentary = host.liveMomentary ? { momentary: (op: unknown) => host.liveMomentary!(op) } : {}
		const records = host.liveRecordOf ? { recordOf: (line: string) => host.liveRecordOf!(line) } : {}
		const texts = [...this.bound.values()].find((other) => other.awareness === note.awareness)?.texts ?? new Set<number>()
		const bound = { path, awareness: note.awareness, properties, relink: () => host.liveAttach(link()), saved: lastSaved(host, path), texts } as Bound
		const had = (text: string) => {
			if (bound.saved !== undefined) return text
			texts.add(printOf(text))
			if (texts.size > KEPT_TEXTS) for (const oldest of texts.values()) if (texts.delete(oldest)) break
			return text
		}
		live = new LiveText(note, {
			text: () => had(host.liveText()),
			incoming: (text, arrived) => host.liveIncoming(had(text), arrived),
			sent: (text) => host.liveSent(had(text)),
			failing: (failing) => asked(() => host.liveFailing?.(failing)),
			// (The path as it is now: a rename moves it, `fileRenamed`. The one bound with went dead at a rename.)
			valid: () => host.liveFile() === bound.path,
			withholds: () => host.liveWithholds?.() === true,
			...ops,
			...held,
			...momentary,
			...records
		})
		bound.live = live
		this.bound.set(host, bound)
		// (Guarded: closing the view's opening drops this, but the note may be part-way through its callbacks then.)
		note.onClosed((reason) => {
			if (this.bound.get(host)?.live !== live) return
			this.unbind(host, false, true)
			// (Bound again to whichever file is there then. One that is new here tells of itself, too: `note-created`.)
			if (reason === PUT_OVER) window.setTimeout(() => void this.refresh(), 1000)
		})
		// → GOTCHA: the level can arrive after binding (opened offline, or before the socket connected). A view
		//   that drew itself writable for a reader would let them edit what's never sent and is written over
		//   when the note closes; given a new link, it draws itself read-only at once.
		note.onLevel?.(() => {
			if (this.bound.get(host)?.live === live) asked(() => host.liveAttach(link()))
		})
	}

	/**
	 * @description Lets a view's note go, its last changes sent first; once the view took in what it waits for, if
	 *   anything (see the class banner).
	 * @param left - the view no longer shows the note (it shows another, or closed), so the note is closed; otherwise
	 *   it's released (see the class banner)
	 * @param now - without waiting: sync stops, or the note was closed under the view. What the view holds back then
	 *   goes with the last send (`liveLeaving`)
	 */
	private unbind(host: LiveHost, left: boolean, now = false): void {
		const bound = this.bound.get(host)
		if (!bound) return
		// (Asked again meanwhile, it waits for the same; once one let go, the rest find nothing bound.)
		const settling = now ? null : asked(() => host.liveSettling?.())
		if (settling) {
			const letGo = () => this.unbind(host, left, true)
			void settling.then(letGo, letGo)
			return
		}
		this.bound.delete(host)
		bound.properties.stop()
		// Its last changes go before the note is let go, what it held back included (a spreadsheet holding its sends
		// while others agree a change: `barrier.ts`), or the document would write over them as the note closes.
		asked(() => host.liveLeaving?.())
		bound.live.sync()
		// What Obsidian last saved from the view, while it still shows this note (a view cleared or moved on holds
		// none, or another note's): the base the file is merged against, as `EditorBindings.unbind` does.
		const base = lastSaved(host, bound.path)
		// The note first: its closing sends what is queued of it (every opening's, `live-notes.ts`), and the view's
		// letting go then changes the device's awareness, which goes out after this task. The other way round, the
		// awareness could reach the others ahead of the last text (`barrier.ts`'s `leave`).
		try {
			if (left) {
				this.leaving.set(host, bound)
				// (Of all its panes here: another one's save may land after this one's, and is no more a program's than this one's is.)
				bound.live.close(() => lastHere(bound.awareness) ?? bound.saved, (text) => hasHere(bound.awareness, text) || bound.texts.has(printOf(text)))
			} else bound.live.release(base)
		} finally {
			asked(() => host.liveAttach(null))
			// (Another pane of the note here shares that awareness, which the view's letting go cleared its part of.)
			for (const other of this.bound.values()) if (other.awareness === bound.awareness) asked(other.relink)
		}
	}

	/**
	 * A note's file was saved (Obsidian's `modify`): what Obsidian saved from a bound view, or one just closed, is kept, as
	 * the view no longer says once it has unloaded.
	 */
	fileSaved(path: string): void {
		for (const [host, bound] of this.leaving) if (host.liveFile() !== bound.path) this.leaving.delete(host)
		for (const [host, bound] of [...this.bound, ...this.leaving]) if (bound.path === path) bound.saved = lastSaved(host, path) ?? bound.saved
	}

	/** Sync stops: a view still on its note releases it; one that left it (no refresh since) closes it. */
	/**
	 * A file or folder was renamed (Obsidian's `rename`): views bound to a note in it stay bound under its new path,
	 * rather than being taken for views that moved to another note.
	 */
	fileRenamed(from: string, to: string): void {
		for (const [host, bound] of this.bound) {
			const moved = bound.path === from ? to : bound.path.startsWith(from + '/') ? to + bound.path.slice(from.length) : null
			if (moved === null) continue
			bound.path = moved
			asked(() => host.liveRenamed?.(moved))
		}
	}

	unbindAll(): void {
		const open = new Set(this.hosts())
		for (const [host, bound] of [...this.bound]) this.unbind(host, !open.has(host) || host.liveFile() !== bound.path, true)
	}
}
