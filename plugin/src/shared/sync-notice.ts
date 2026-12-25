/*
	──────────────────────────────
	   Sync's notice in a canvas view
	──────────────────────────────
	Views that hide Obsidian's status bar (drawings, spreadsheets) lose sync's status item with it, so
	they show sync's state at their top middle instead, only while it needs attention or a big download
	(a first sync) runs. This is the state → notice part; `SyncNotice.svelte` draws it.

	→ NOTE: a download's notice names its size and never its progress: it's made once, when the download
	  starts, not every second over the person's work. The settings show how far it got.
*/

import type OxidianPlugin from '../main'

/** What a view shows at the top while sync needs attention (offline, paused, files left out) or a big download runs. */
export interface SyncNotice {
	/** The Lucide icon shown before the label. */
	icon: string
	/** The words shown. */
	label: string
	/** On hover, and for screen readers. */
	detail: string
}

const notices: Record<string, SyncNotice> = {
	offline: { icon: 'lucide-cloud-off', label: 'Offline', detail: 'Offline: changes are kept and sent when back online' },
	paused: { icon: 'lucide-pause-circle', label: 'Files missing', detail: 'Files are missing here: see Oxidian settings' },
	incomplete: { icon: 'lucide-alert-triangle', label: 'Not all synced', detail: "Some files couldn't be synced: see Oxidian settings" }
}

/** A download's notice: what it says for a download of `files` files. */
function downloading(files: number): SyncNotice {
	return {
		icon: 'lucide-refresh-cw',
		label: 'Syncing',
		detail: `Syncing: receiving ${files.toLocaleString('en-US')} files from the server. Oxidian settings show how far it got.`
	}
}

/** The part of the sync feature a view listens to. */
interface SyncLike {
	/** Sync's state; only `offline`, `paused` and `incomplete` show a notice of their own. */
	state: string
	/** A big download running now, by its size as it started (see `bigDownload` in status-text.ts), or null. */
	bigDownload?: number | null
	/** Calls `fn` whenever the state or the big download may have changed; returns a cleanup. */
	onChange(fn: () => void): () => unknown
}

/**
 * Calls `fn` with sync's notice (offline, paused, files left out, or a big download), or null, now and
 * whenever that changes. A state needing attention wins over a download. Without sync set up (state `off`)
 * there's never a notice.
 *
 * @param sync - The sync feature, or undefined when it isn't loaded (then `fn` is never called).
 * @param fn - Receives the notice to show, or null to show none; called only when that changes.
 * @returns A cleanup that stops listening.
 */
export function watchSync(sync: SyncLike | undefined, fn: (notice: SyncNotice | null) => void): () => void {
	if (!sync) return () => {}
	let last: string | null = null
	const update = () => {
		const files = sync.state === 'off' ? null : (sync.bigDownload ?? null)
		// Keyed on a download running, not on its size: shown once per download, however its count moves.
		const key = sync.state in notices ? sync.state : files !== null ? 'download' : ''
		if (key === last) return
		last = key
		fn(notices[key] ?? (files !== null ? downloading(files) : null))
	}
	update()
	const off = sync.onChange(update)
	return () => void off()
}

/**
 * The plugin's sync feature, as a view listens to it.
 * (Sync registers after drawings and spreadsheets, so it's looked up when a view opens, not when it's made.)
 */
export const syncOf = (plugin: OxidianPlugin): SyncLike | undefined => plugin.sync as SyncLike | undefined
