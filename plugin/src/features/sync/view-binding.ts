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
	private readonly pending = new Set<LiveHost>()
	private readonly retries = new Map<string, number>()

	constructor(
		private readonly app: App,
		private readonly engine: () => SyncEngine | null
	) {}

	/** Matches bindings to what's open now: binds views that loaded a note, lets go of ones that left it. */
	async refresh(): Promise<void> {
		const engine = this.engine()
		const seen = new Set<LiveHost>()
		const hosts: LiveHost[] = []
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view: View = leaf.view
			if (isLiveHost(view)) hosts.push(view)
		})
		for (const host of hosts) {
			const path = host.liveFile()
			if (!path) continue
			seen.add(host)
			const current = this.bound.get(host)
			if (current?.path === path) continue
			if (current) this.unbind(host)
			if (engine && !this.pending.has(host)) await this.bind(engine, host, path)
		}
		for (const host of [...this.bound.keys()]) if (!seen.has(host)) this.unbind(host)
	}

	private async bind(engine: SyncEngine, host: LiveHost, path: string): Promise<void> {
		this.pending.add(host)
		try {
			const note = await engine.openNote(path)
			if (!note) {
				// Not synced yet (a brand-new spreadsheet, a rename still queued): look again shortly, a few times.
				const tries = (this.retries.get(path) ?? 0) + 1
				this.retries.set(path, tries)
				if (tries <= 10) window.setTimeout(() => void this.refresh(), 1000)
				return
			}
			// The view moved to another note (or closed) while this one was being opened.
			if (host.liveFile() !== path) {
				note.close()
				return
			}
			this.retries.delete(path)
			this.attach(host, path, note)
		} finally {
			this.pending.delete(host)
		}
	}

	private attach(host: LiveHost, path: string, note: LiveNote): void {
		let live: LiveText | null = null
		const link: LiveLink = {
			changed: () => live?.changed(),
			awareness: note.awareness,
			get readOnly() {
				return note.level === 'read'
			}
		}
		// Bound first, so the view merges what the document has as a live change, not a disk one.
		host.liveAttach(link)
		live = new LiveText(note, {
			text: () => host.liveText(),
			incoming: (text) => host.liveIncoming(text),
			sent: (text) => host.liveSent(text),
			valid: () => host.liveFile() === path
		})
		this.bound.set(host, { path, live })
		note.onClosed(() => this.unbind(host))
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
