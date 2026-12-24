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

import { AWARENESS_FIELDS } from '@oxidian/protocol'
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
	/**
	 * Another program changed the note's file: asked before any of that is taken in, as it goes to everyone from here
	 * (`SyncEngine.mayTakeIn`). False: another file may have been put there. The view was let go of by then (`liveAttach(null)`), and takes
	 * the file as one that isn't live.
	 * @param text - what the file holds now
	 * @param had - what it held before, as this view last read or wrote it
	 */
	mayTakeIn?(text: string, had: string): Promise<boolean>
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
	/** The view threw, so nothing of it is sent now (true), or it is read and sent again (`LiveTextView.failing`). Optional. */
	liveFailing?(failing: boolean): void
	/** Whether one of `liveOps` is only for the devices in the note right now (`LiveTextView.momentary`). Optional. */
	liveMomentary?(op: unknown): boolean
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
export const PLACE_FIELD = AWARENESS_FIELDS.place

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

/*
	──────────────────────────────
	   Drafts and pointer motion
	──────────────────────────────
	Beside the place, two more awareness fields any view can share (`shared/live-presence.ts` sends and plays
	them back): what this person has in hand and hasn't committed yet (a stroke being drawn, a text being typed,
	a shape being dragged), and the pointer's motion as timestamped samples, so the others can draw it smoothly
	however few messages carry it. Neither is ever written into the note: the note changes only when the gesture
	or the edit is committed, as it always has, so undo, the disk and version history never see a draft.

	→ KEY: both come from another device and are checked before use (`draftOf`, `motionOf`); a view checks its
	  draft's `body` itself. An older client reads only the fields it knows, so it ignores both and shows no preview.
	→ NOTE: times are the SENDER's clock (ms). A receiver never compares them with its own clock directly: it
	  maps them through the gap it measured (`PeerTimeline` in `live-presence.ts`).
*/

/**
 * The awareness field a draft is kept in (`Draft`). Named in the protocol, as the server takes it out of what a
 * read-only connection sends (`IN_HAND_FIELDS`).
 */
export const DRAFT_FIELD = AWARENESS_FIELDS.draft

/** The awareness field pointer motion is kept in (`Motion`). Readers send it too: alone it moves nothing. */
export const MOTION_FIELD = AWARENESS_FIELDS.motion

/**
 * Something this person has in hand and hasn't committed: shown to the others as a preview, never written
 * into the note. While `held` it's sent again at least every `heartbeatMs` (its `at` moves on), so a device that
 * went away mid-gesture leaves no ghost: receivers drop a held draft they haven't heard of for `draftTimeoutMs`.
 */
export interface Draft {
	/** Which kind of view it's from (as `Place['kind']`): a view reads only its own kind's drafts. */
	kind: string
	/** Counts this person's drafts: a new gesture or edit is a new one. */
	seq: number
	/** When `body` was taken, on the sender's clock (ms): previews are played back in step with the pointer. */
	t: number
	/** When this was sent, on the sender's clock (ms): moves on with every send, the heartbeat included. */
	at: number
	/**
	 * `held`: still in hand. `dropped`: committed, so the change itself is on its way through the note: a receiver
	 * keeps showing the preview until it sees that change arrive (or for `dropLingerMs`), so nothing flickers back.
	 * A draft given up (Escape, the pointer taken away) is simply removed (the field set to null).
	 */
	state: 'held' | 'dropped'
	/** The view's own description of what's in hand, checked by that view before it's drawn. */
	body: unknown
}

/**
 * The pointer's motion since the last send: samples taken about 60 times a second, sent together about every
 * `packetMs`, so motion is smooth on the other side at a tenth of the messages. The latest sent samples are
 * repeated in the next packet (a receiver takes each `t` once), so a packet lost in a coalesced send costs nothing.
 */
export interface Motion {
	/** Counts this person's runs of motion: a new run (the pointer back over the view) isn't joined to the last one. */
	seq: number
	/** When this was sent, on the sender's clock (ms). */
	at: number
	/**
	 * `[t, ...values]`: when, on the sender's clock (ms), then the view's own numbers (a drawing: the pointer in
	 * world coordinates, then whatever the gesture in hand adds, such as how far a drag has moved).
	 */
	samples: number[][]
}

/** Most samples one packet may carry (a sender held up a while sends only its latest). */
export const maxSamples = 32
/** Most values a sample may carry after its time. */
export const maxSampleValues = 8
/** Longest a draft's kind may be. */
const maxKindLength = 32

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/**
 * @description Another person's draft as received, checked: null for anything that isn't one (an older or
 *   broken client). The body isn't looked into: that's the view's (`drawingDraftOf`).
 */
export function draftOf(value: unknown): Draft | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	const d = value as Record<string, unknown>
	if (typeof d.kind !== 'string' || !d.kind || d.kind.length > maxKindLength) return null
	if (!finite(d.seq) || !finite(d.t) || !finite(d.at)) return null
	if (d.state !== 'held' && d.state !== 'dropped') return null
	if (d.body === undefined) return null
	return { kind: d.kind, seq: d.seq, t: d.t, at: d.at, state: d.state, body: d.body }
}

/**
 * @description Another person's motion as received, checked: null for anything that isn't motion. Samples that
 *   aren't a time and one to `maxSampleValues` finite numbers are left out, as are any past `maxSamples` (the
 *   latest are kept), and the rest are put in time order, each time once.
 */
export function motionOf(value: unknown): Motion | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	const m = value as Record<string, unknown>
	if (!finite(m.seq) || !finite(m.at) || !Array.isArray(m.samples)) return null
	const byTime = new Map<number, number[]>()
	for (const sample of m.samples.slice(-maxSamples)) {
		if (!Array.isArray(sample) || sample.length < 2 || sample.length > maxSampleValues + 1 || !sample.every(finite)) continue
		byTime.set(sample[0], sample as number[])
	}
	return { seq: m.seq, at: m.at, samples: [...byTime.values()].sort((a, b) => a[0] - b[0]) }
}

/** One other person (or another device of this person) in the note, as a view draws them. */
export interface Peer {
	/** Awareness client id: stable while they have the note open. */
	id: number
	name: string
	/** `#rrggbb`. */
	color: string
	place: Place | null
	/** What they have in hand (`DRAFT_FIELD`), checked; absent when nothing (or from a client that sends none). */
	draft?: Draft
	/** Their pointer's latest motion (`MOTION_FIELD`), checked; absent when none came with their latest state. */
	motion?: Motion
}

/** Everyone else in the note, with a valid colour (a bad one falls back to a neutral grey). */
export function peersOf(awareness: Awareness): Peer[] {
	const peers: Peer[] = []
	for (const [id, state] of awareness.getStates()) {
		if (id === awareness.clientID || !state) continue
		peers.push(peerOf(id, state))
	}
	return peers
}

/** One other person's awareness state, as a view reads it (`peersOf`). */
export function peerOf(id: number, state: Record<string, unknown>): Peer {
	const user = (state as { user?: { name?: unknown; color?: unknown } }).user
	const color = typeof user?.color === 'string' && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : '#888888'
	const name = typeof user?.name === 'string' && user.name ? user.name : 'Someone'
	const place = state[PLACE_FIELD]
	const peer: Peer = { id, name, color, place: place && typeof place === 'object' ? (place as Place) : null }
	const draft = draftOf(state[DRAFT_FIELD])
	if (draft) peer.draft = draft
	const motion = motionOf(state[MOTION_FIELD])
	if (motion) peer.motion = motion
	return peer
}
