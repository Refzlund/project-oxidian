/*
	──────────────────────────────
	   Sync's notice in a canvas view
	──────────────────────────────
	Views that hide Obsidian's status bar (drawings, spreadsheets) lose sync's status item with it, so
	they show sync's state at their top middle instead, only while it needs attention. This is the
	state → notice part; `SyncNotice.svelte` draws it.
*/

import type OxidianPlugin from '../main'

/** What a view shows at the top while sync needs attention (offline, paused, files left out). */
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
	paused: { icon: 'lucide-pause-circle', label: 'Sync paused', detail: 'Sync paused: see Oxidian settings' },
	incomplete: { icon: 'lucide-alert-triangle', label: 'Not all synced', detail: "Some files couldn't be synced: see Oxidian settings" }
}

/** The part of the sync feature a view listens to. */
interface SyncLike {
	/** Sync's state; only `offline`, `paused` and `incomplete` show a notice. */
	state: string
	/** Calls `fn` whenever the state may have changed; returns a cleanup. */
	onChange(fn: () => void): () => unknown
}

/**
 * Calls `fn` with sync's notice (offline, paused, or files left out), or null, now and whenever that
 * changes. Without sync set up (state `off`) there's never a notice.
 *
 * @param sync - The sync feature, or undefined when it isn't loaded (then `fn` is never called).
 * @param fn - Receives the notice to show, or null to show none; called only when that changes.
 * @returns A cleanup that stops listening.
 */
export function watchSync(sync: SyncLike | undefined, fn: (notice: SyncNotice | null) => void): () => void {
	if (!sync) return () => {}
	let last: string | null = null
	const update = () => {
		const key = sync.state in notices ? sync.state : ''
		if (key === last) return
		last = key
		fn(notices[key] ?? null)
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
