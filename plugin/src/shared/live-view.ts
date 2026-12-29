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
	/**
	 * Where this device's document is once everything the view has changed is in it (sent at once): what a dropped
	 * draft carries (`Draft.mark`). Null when that can't be promised (the view is holding its sends); one naming nothing when
	 * the changes are in it but can't be told by a clock (they only took text out). Optional.
	 */
	mark?(): DraftMark | null
	/** Whether this device's view has everything another's `mark` names; null when that can't be told. Optional. */
	covers?(mark: DraftMark): boolean | null
	/**
	 * What this device's own change of the note's properties waits for, if there may be one: `unread`: the note's file
	 * changed and the view hasn't taken that in; `unsent`: the server hasn't said that it has them, or the note isn't open there now. Null when there is
	 * none. What a view shares beside the note comes after them: nothing in hand goes to the others, or stays with them,
	 * while there is one (`PresenceSource.waitsFor`). Optional: read it with `propertiesWaitOf`, which has a link without it
	 * wait for good.
	 */
	propertiesWait?(): PropertiesWait
}

/** What a change of a note's properties waits for (`LiveLink.propertiesWait`). */
export type PropertiesWait = 'unread' | 'unsent' | null

/** What a link's note's properties wait for (`LiveLink.propertiesWait`). One that can't say is taken to wait: nothing in hand is shared then. */
export const propertiesWaitOf = (link: LiveLink): PropertiesWait => (link.propertiesWait ? link.propertiesWait() : 'unsent')

/** Per segment of a note's document: a device's Yjs client id and its clock there (`LiveText.mark`). */
export type DraftMark = Record<string, [client: number, clock: number]>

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
	/** Which record a line of the note is, or null (`LiveTextView.recordOf`), for a view that writes one line for each. Optional. */
	liveRecordOf?(line: string): string | null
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
	/**
	 * Whether the view keeps changes it made out of `liveText` for now (a spreadsheet waiting on a change of rows
	 * another device asked for: `barrier.ts`), so what it shows isn't all in the document yet
	 * (`LiveTextView.withholds`). Read for `LiveLink.mark`. Optional: a view without it never does.
	 */
	liveWithholds?(): boolean
	/** Whether the note's file changed and the view hasn't taken that in yet. Read for `LiveLink.propertiesWait`. Optional. */
	liveUnread?(): boolean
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
 * into the note. While `held`, and with a body, it's sent again at least every `heartbeatMs` (its `at` moves on), so a device that
 * went away mid-gesture leaves no ghost: receivers drop a held draft they haven't heard of for `draftTimeoutMs`.
 */
export interface Draft {
	/** Which kind of view it's from (as `Place['kind']`): a view reads only its own kind's drafts. */
	kind: string
	/** Counts this person's drafts: a new gesture or edit is a new one, and so is one that has a body from now on. */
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
	/** The view's own description of what's in hand, checked by that view before it's drawn. Null: something is, with nothing to show of it. */
	body: unknown
	/**
	 * Dropped: where the sender's document was once its commit was in (`LiveLink.mark`). A receiver whose view
	 * `covers` it has the change, whichever arrived first, so the preview can give way to it. Absent when the sender
	 * couldn't promise one (then the view compares content).
	 */
	mark?: DraftMark
	/**
	 * How the draft before this one ended, when this one followed at once (a cell committed with Enter, the next one
	 * typed in): only the latest state goes out, so its drop may never have been sent on its own. Its number, and its
	 * `mark` if it had one; or that it was given up. Optional: without it, receivers take it as dropped.
	 */
	last?: { seq: number; mark?: DraftMark; givenUp?: true }
	/**
	 * The states `body` went through since the last send, oldest first, each to be shown at its own `t` (a keystroke in
	 * a packet of several: `PresencePublisher.stepped`). Each is written against the state after it (the next step, the
	 * last against `body`) as a `DraftStep`, so a keystroke costs about its own size. Read with `draftSteps`.
	 */
	steps?: DraftStep[]
	/**
	 * Held, and left as it is for a while (`restAfterMs`), so it isn't sent again every `heartbeatMs`: a receiver goes on
	 * showing it for `restTimeoutMs` after it last heard of this person.
	 */
	rests?: true
}

/**
 * One earlier state of a draft's body, as its JSON written against the JSON of the state after it: `[t, head, tail,
 * middle]` is that newer text's first `head` characters, then `middle`, then its last `tail` characters.
 */
export type DraftStep = [t: number, head: number, tail: number, middle: string]

/**
 * @description The steps of the draft states `states` (oldest first, as JSON), written against the state after each and
 *   the last against `newest` (the body's JSON): see `DraftStep`.
 */
export function encodeSteps(states: readonly { t: number; json: string }[], newest: string): DraftStep[] {
	const out: DraftStep[] = []
	let newer = newest
	for (let i = states.length - 1; i >= 0; i--) {
		const { t, json } = states[i]
		let head = 0
		const most = Math.min(json.length, newer.length)
		while (head < most && json[head] === newer[head]) head++
		let tail = 0
		while (tail < most - head && json[json.length - 1 - tail] === newer[newer.length - 1 - tail]) tail++
		out.unshift([t, head, tail, json.slice(head, json.length - tail)])
		newer = json
	}
	return out
}

/**
 * @description A received draft's steps as the bodies they were, oldest first, each at its time. None when there are
 *   none, or when they don't rebuild into JSON (a broken or hostile sender: the draft still shows, step by packet).
 *   → GOTCHA: rebuilt against `JSON.stringify(draft.body)`, which is the sender's own JSON of it: the awareness carries
 *     the body as that JSON, and a parse keeps its keys' order.
 */
export function draftSteps(draft: Draft): { t: number; body: unknown }[] {
	const steps = draft.steps
	if (!steps?.length) return []
	const out: { t: number; body: unknown }[] = []
	let chars = 0
	let newer: string
	try {
		newer = JSON.stringify(draft.body) ?? 'null'
	} catch {
		// RECOVER: a body nested deeper than can be written as JSON (parsing goes deeper) has no steps to rebuild.
		return []
	}
	for (let i = steps.length - 1; i >= 0; i--) {
		const [t, head, tail, middle] = steps[i]
		if (head + tail > newer.length) return []
		const json = newer.slice(0, head) + middle + newer.slice(newer.length - tail)
		chars += json.length
		if (json.length > maxStepChars || chars > maxStepsChars) return []
		try {
			out.unshift({ t, body: JSON.parse(json) })
		} catch {
			// RECOVER: another device's steps that aren't JSON, or are nested too deep to read, are left out; its draft shows
			// as it is now.
			return []
		}
		newer = json
	}
	return out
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
/** Longest one draft state rebuilt from its step may be (as JSON): a view's draft is far smaller. */
const maxStepChars = 120_000
/** Longest all of one packet's steps together may be, rebuilt: as many states of the longest text a cell sends fit. */
const maxStepsChars = 250_000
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
	const draft: Draft = { kind: d.kind, seq: d.seq, t: d.t, at: d.at, state: d.state, body: d.body }
	const mark = markOf(d.mark)
	if (mark) draft.mark = mark
	const steps = stepsOf(d.steps, d.t)
	if (steps) draft.steps = steps
	const last = lastOf(d.last)
	if (last) draft.last = last
	if (d.rests === true) draft.rests = true
	return draft
}

/** How the draft before ended (`Draft.last`), as received, checked; null for anything else (ignored). */
function lastOf(value: unknown): Draft['last'] | null {
	if (!value || typeof value !== 'object') return null
	const { seq, mark, givenUp } = value as Record<string, unknown>
	if (!finite(seq)) return null
	if (givenUp === true) return { seq, givenUp }
	const checked = markOf(mark)
	return checked ? { seq, mark: checked } : { seq }
}

/**
 * A draft's steps as received, checked: at most `maxSamples`, each a time before the draft's own and after the step
 * before it, two whole numbers and a string within `maxStepChars`; null for anything else (ignored, the draft kept).
 */
function stepsOf(value: unknown, before: number): DraftStep[] | null {
	if (!Array.isArray(value) || !value.length || value.length > maxSamples) return null
	const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
	let last = -Infinity
	for (const step of value) {
		if (!Array.isArray(step) || step.length !== 4) return null
		const [t, head, tail, middle] = step
		if (!finite(t) || t <= last || t >= before || !whole(head) || !whole(tail) || typeof middle !== 'string' || middle.length > maxStepChars) return null
		last = t
	}
	return value.map((step) => [step[0], step[1], step[2], step[3]] as DraftStep)
}

/** Most segments a mark may name. */
const maxMarkSegments = 64

/** A mark as received, checked: segment keys, and pairs of whole numbers; null for anything else (ignored). */
function markOf(value: unknown): DraftMark | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	const entries = Object.entries(value)
	if (!entries.length || entries.length > maxMarkSegments) return null
	const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
	const out: DraftMark = {}
	for (const [key, pair] of entries) {
		if (key.length > 200 || !Array.isArray(pair) || pair.length !== 2 || !whole(pair[0]) || !whole(pair[1])) return null
		out[key] = [pair[0], pair[1]]
	}
	return out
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
