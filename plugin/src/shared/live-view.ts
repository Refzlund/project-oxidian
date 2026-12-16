/*
	──────────────────────────────
	   Views bound to a live note
	──────────────────────────────
	A view that shows a note as something other than text (a spreadsheet, a drawing) is bound to the note's
	live Yjs document by sync (`features/sync/view-binding.ts`), as Markdown editors are. This is the part a
	view implements, and what it gets back: kept here so the views don't import the sync feature.

	→ KEY: while bound, the live document is the truth and the view's base for merging is its text, not the
	  disk's. Obsidian's own saves still write the disk; their `modify` events are the view's own writes coming
	  back and must not be merged in as someone else's change (they can be older than what arrived live).
*/

import type { Awareness } from 'y-protocols/awareness'
import type OxidianPlugin from '../main'

/** What a bound view gets from sync. */
export interface LiveLink {
	/** Call on every local change: the view's text goes to everyone with the note open, at once. */
	changed(): void
	/** Who else has the note open, and where they are; set this view's own place with `setLocalStateField`. */
	readonly awareness: Awareness
	/**
	 * This person may only read the note: local changes aren't sent. Fixed for this link: when the level
	 * changes (the server's answer came after binding), the view is given a new link (`liveAttach` again).
	 */
	readonly readOnly: boolean
	/** The note's id in sync, which a rename doesn't change. Optional. */
	readonly fileId?: string
}

/**
 * Another device's structural change, as the binding hands it over (`ArrivedOp` in sync-client): the change as its
 * view made it, how many of this view's latest sends its author hadn't received, whether what it raced can't be
 * told (some of its author's earlier ones never arrived), and its author's binding (whose changes come in order).
 */
export interface LiveArrival {
	op: unknown
	unseen: number
	gap: boolean
	author: string
}

/** What a view implements to be bound live (see `LiveTextView` in sync-client, which these feed). */
export interface LiveHost {
	/** The path of the note whose text the view has loaded, or null before it has read one (or after letting it go). */
	liveFile(): string | null
	/** The note's whole text as the view has it now, every local change written in. */
	liveText(): string
	/**
	 * Another device's text arrived (with the structural changes that came with it, for a view with `liveOps`):
	 * merge it in, keeping local changes not yet sent; returns whether any remain.
	 */
	liveIncoming(text: string, arrived?: readonly LiveArrival[]): boolean
	/** The live document now holds `text`, this view's changes included. */
	liveSent(text: string): void
	/** Bound (a link) or let go (null). */
	liveAttach(link: LiveLink | null): void
	/**
	 * The structural changes made since last asked, to go beside the text (`LiveTextView.ops`). Optional: a view
	 * without it merges texts alone.
	 */
	liveOps?(): Record<string, unknown>[]
	/**
	 * Whether the view is holding what arrived without showing it, waiting for another device's answer
	 * (`LiveTextView.held`): nothing is sent meanwhile. Optional: a view without it never holds.
	 */
	liveHeld?(): boolean
	/**
	 * The binding is about to let the note go (`ViewBindings.unbind`): anything the view holds back from its sends
	 * goes with the last one, which follows at once. Optional.
	 */
	liveLeaving?(): void
	/**
	 * While the view, letting its note go, still waits for something it must take in first (a spreadsheet holding
	 * its sends for a change another device asked for: `barrier.ts`), what settles once it did and committed what
	 * was being typed: the binding lets the note go then, sending that, not before (`ViewBindings.unbind`). Null when
	 * nothing is waited for. Optional.
	 */
	liveSettling?(): Promise<void> | null
	/**
	 * The note it is bound to was renamed to `path` (`ViewBindings.fileRenamed`). A view Obsidian is closing gets no
	 * `onRename` (it unloads before it closes), so one still letting its note go learns it only here. Optional.
	 */
	liveRenamed?(path: string): void
}

/** Whether a view can be bound live. */
export function isLiveHost(view: unknown): view is LiveHost {
	return typeof (view as Partial<LiveHost> | null)?.liveAttach === 'function'
}

/**
 * Asks sync to look at the bound views again (a view loaded or let go of a note). Does nothing without sync.
 */
export function refreshLiveViews(plugin: OxidianPlugin): void {
	;(plugin.sync as { refreshViews?: () => void } | undefined)?.refreshViews?.()
}

/** The awareness field a view's place is kept in, per kind of view, so each view reads only its own kind. */
export const PLACE_FIELD = 'place'

/** Where someone is in a spreadsheet or a drawing, as shared with everyone who has the note open. */
export type Place =
	| {
			kind: 'sheet'
			/** The sheet (tab) id shown. */
			sheet: string
			/** The selected ranges, by 0-based row and column, inclusive. */
			ranges: { r1: number; c1: number; r2: number; c2: number }[]
			/** The active cell. */
			row: number
			col: number
			/** A cell's text being typed in. */
			editing: boolean
	  }
	| {
			kind: 'drawing'
			/** The pointer, in drawing (world) coordinates; null while it's off the canvas. */
			x: number | null
			y: number | null
			/** The selected elements' ids. */
			selected: string[]
	  }

/** One other person (or another device of this person) in the note, as a view draws them. */
export interface Peer {
	/** Awareness client id: stable while they have the note open. */
	id: number
	name: string
	/** `#rrggbb`. */
	color: string
	place: Place | null
}

/** Everyone else in the note, with a valid colour (a bad one falls back to a neutral grey). */
export function peersOf(awareness: Awareness): Peer[] {
	const peers: Peer[] = []
	for (const [id, state] of awareness.getStates()) {
		if (id === awareness.clientID || !state) continue
		const user = (state as { user?: { name?: unknown; color?: unknown } }).user
		const color = typeof user?.color === 'string' && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : '#888888'
		const name = typeof user?.name === 'string' && user.name ? user.name : 'Someone'
		const place = (state as Record<string, unknown>)[PLACE_FIELD]
		peers.push({ id, name, color, place: place && typeof place === 'object' ? (place as Place) : null })
	}
	return peers
}
