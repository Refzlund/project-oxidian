import type { App, View } from 'obsidian'
import { LiveText, type LiveNote, type SyncEngine } from '@oxidian/sync-client'
import { isLiveHost, type LiveHost, type LiveLink } from '../../shared/live-view'

/** One view bound to its note. */
interface Bound {
	path: string
	live: LiveText
}

/**
 * Binds every open view that shows a note as something other than text (spreadsheets, drawings: `LiveHost`) to
 * the note's live document, as `EditorBindings` does for Markdown editors. Their changes then reach everyone with
 * the note open as they happen, and other people's reach them, merged by the view itself.
 *
 * → KEY: letting a note go follows the editor binding's rule. Only a view that LEFT the note (it shows another, or
 *   closed) closes it, which writes the document over the file. A view still on it releases it, and so does an
 *   opening the view never fed: the file is merged as any save, so a save the view makes is never overwritten by a
 *   queued write.
 */
export class ViewBindings {
	private readonly bound = new Map<LiveHost, Bound>()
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
	 */
	refresh(): Promise<void> {
		if (this.running) {
			this.again = true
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
		const engine = this.engine()
		for (const host of this.hosts()) {
			const path = host.liveFile()
			const current = this.bound.get(host)
			if (current && current.path !== path) this.unbind(host, true)
			if (!path || current?.path === path || !engine) continue
			await this.bind(engine, host, path)
		}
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
		this.attach(host, path, note)
	}

	private attach(host: LiveHost, path: string, note: LiveNote): void {
		let live: LiveText | null = null
		/** A link as the note is now: `readOnly` is fixed in it, so a view watching its link sees a change. */
		const link = (): LiveLink => ({ changed: () => live?.changed(), awareness: note.awareness, readOnly: note.level === 'read' })
		// Bound first, so the view merges what the document has as a live change, not a disk one.
		host.liveAttach(link())
		live = new LiveText(note, {
			text: () => host.liveText(),
			incoming: (text) => host.liveIncoming(text),
			sent: (text) => host.liveSent(text),
			valid: () => host.liveFile() === path
		})
		this.bound.set(host, { path, live })
		// (Guarded: closing the view's opening drops this, but the note may be part-way through its callbacks then.)
		note.onClosed(() => {
			if (this.bound.get(host)?.live === live) this.unbind(host, false)
		})
		// → GOTCHA: the level can arrive after binding (opened offline, or before the socket connected). A view
		//   that drew itself writable for a reader would let them edit what's never sent and is written over
		//   when the note closes; given a new link, it draws itself read-only at once.
		note.onLevel?.(() => {
			if (this.bound.get(host)?.live === live) host.liveAttach(link())
		})
	}

	/**
	 * @description Lets a view's note go, its last changes sent first. `left`: the view no longer shows the note (it
	 *   shows another, or closed), so the note is closed; otherwise it's released (see the class banner).
	 */
	private unbind(host: LiveHost, left: boolean): void {
		const bound = this.bound.get(host)
		if (!bound) return
		this.bound.delete(host)
		// Its last changes go before the note is let go.
		bound.live.sync()
		try {
			host.liveAttach(null)
		} finally {
			if (left) bound.live.close()
			else bound.live.release()
		}
	}

	/** Sync stops: a view still on its note releases it; one that left it (no refresh since) closes it. */
	unbindAll(): void {
		const open = new Set(this.hosts())
		for (const [host, bound] of [...this.bound]) this.unbind(host, !open.has(host) || host.liveFile() !== bound.path)
	}
}
