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
			if (current && current.path !== path) this.unbind(host)
			if (!path || current?.path === path || !engine) continue
			await this.bind(engine, host, path)
		}
		const open = new Set(this.hosts())
		for (const [host, bound] of [...this.bound]) if (!open.has(host) || host.liveFile() !== bound.path) this.unbind(host)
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
		// The view moved to another note (or closed) while this one was being opened: that one is bound next.
		if (host.liveFile() !== path) {
			note.close()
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
		// (Structural changes go beside the text only for a view that makes them: `liveOps`.)
		const ops = host.liveOps ? { ops: () => host.liveOps!() } : {}
		const held = host.liveHeld ? { held: () => host.liveHeld!() } : {}
		live = new LiveText(note, {
			text: () => host.liveText(),
			incoming: (text, arrived) => host.liveIncoming(text, arrived),
			sent: (text) => host.liveSent(text),
			valid: () => host.liveFile() === path,
			...ops,
			...held
		})
		this.bound.set(host, { path, live })
		// (The note's own list: still called after this view moved on, while another pane keeps the note open.)
		note.onClosed(() => {
			if (this.bound.get(host)?.live === live) this.unbind(host)
		})
		// → GOTCHA: the level can arrive after binding (opened offline, or before the socket connected). A view
		//   that drew itself writable for a reader would let them edit what's never sent and is written over
		//   when the note closes; given a new link, it draws itself read-only at once.
		note.onLevel?.(() => {
			if (this.bound.get(host)?.live === live) host.liveAttach(link())
		})
	}

	private unbind(host: LiveHost): void {
		const bound = this.bound.get(host)
		if (!bound) return
		this.bound.delete(host)
		// Its last changes go before the note is let go (the engine then writes it to disk).
		bound.live.sync()
		try {
			host.liveAttach(null)
		} finally {
			bound.live.close()
		}
	}

	unbindAll(): void {
		for (const host of [...this.bound.keys()]) this.unbind(host)
	}
}
