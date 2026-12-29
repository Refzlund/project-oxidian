/*
	──────────────────────────────
	   Presence, smooth and live
	──────────────────────────────
	How a view bound live shares where this person is and what they have in hand, and plays the others' back
	smoothly: the sending half (`presencePublisher`) and the receiving half (`PeerTimeline`, driven by
	`PeerPlayback`). The fields themselves, and their checks, are in `live-view.ts` (`PLACE_FIELD`, `MOTION_FIELD`,
	`DRAFT_FIELD`). Nothing here knows a view's kind: drawings and spreadsheets use it.

	Smoothness comes from the SAMPLE rate and the playback; what's billed is the MESSAGE rate (the server counts
	each socket message as 1/20 of a request: `server/tests/e2e-budget.test.ts`). So the pointer is sampled about
	60 times a second and the samples go together about every `packetMs`, about 10 messages a second while it
	moves (1.2× the 8 a second the drawing's pointer cost before, every 120 ms), nothing while it's still, and
	nothing while nobody else is there: whoever comes is sent where it is then. The others play them back
	interpolated, on every frame, as little behind as the line allows: some 110 ms on an even one, `playoutMs` at most.

	→ KEY: one awareness update per packet, carrying the place, the motion and the draft together: setting the
	  fields one by one would be one message each whenever the sync engine's 50 ms throttle lets them through.
	→ KEY: a draft is never written into the note. It's shown to the others until it's committed (the note then
	  changes as it always has) or given up. A device that goes away mid-gesture leaves no ghost: a held draft with
	  something to show is sent again at least every `heartbeatMs`, and receivers drop one not heard of for `draftTimeoutMs`. One left as it
	  is for `restAfterMs`, of a view that lets it (`PresenceSource.away`), says so (`Draft.rests`) and is sent again
	  only every `restBeatMs`, so receivers drop that one after `restTimeoutMs` without a word. (Not left to the
	  awareness, which says every 15 s that its person is there: somebody whose line broke for a moment, and who missed
	  that it changed or went, would have it wrong that long.)
	→ KEY: nothing in hand goes while nobody else is there: who comes is sent it then.
	→ GOTCHA: the note's change and the awareness travel separately (the edit batch and the awareness throttle,
	  and the server stores the one before passing it on but passes the other at once), so a draft's end can
	  arrive before or after the change it ended in. A dropped draft is kept (`lingering`) until the view says
	  the change arrived (`settle`), or for `dropLingerMs`: otherwise what was dragged would flick back to where it
	  started for a moment.
*/

import type { Awareness } from 'y-protocols/awareness'
import { DRAFT_FIELD, draftSteps, encodeSteps, maxSamples, MOTION_FIELD, peerOf, peersOf, PLACE_FIELD, type Draft, type DraftMark, type Motion, type Peer, type PropertiesWait } from './live-view'

/** Least time between two pointer samples, in ms (about 60 a second). */
export const sampleMs = 16
/**
 * Least time between two packets while the pointer moves or a draft changes, in ms. This sets how far behind the others see it (about
 * this and 10 ms on an even line, and the network's trip) and what it costs: 10 messages a second, about 1,800 billed requests an hour
 * of non-stop motion against 3,500 an hour for a person's live editing.
 */
export const packetMs = 100
/** While a draft that shows something is held and nothing changes, it's sent again this often, so receivers know it's still in hand. */
export const heartbeatMs = 500
/** Reading the note's file takes no longer, as a rule: packets wait that long for it before what is in hand is taken away (`PresenceSource.waitsFor`). */
const readWithinMs = 300
/** A receiver drops a held draft whose sender it hasn't heard from in this long (it went away mid-gesture). */
export const draftTimeoutMs = 1500
/** A held draft that hasn't changed for this long (or at once, in a window that was left) rests: it is sent again only every `restBeatMs`. */
export const restAfterMs = 5000
/** While a draft rests, it's sent again this often: who missed what came before has it right by then. */
export const restBeatMs = 5000
/** A receiver drops a resting draft whose sender it hasn't heard from in this long: two of `restBeatMs`, and some time for a slow line. */
export const restTimeoutMs = 12_000
/** How long a device that is there may say nothing of itself: y-protocols renews its state after 15 s, and looks every 3. */
const saidWithinMs = 18_500
/** A receiver keeps a dropped draft at most this long while waiting for the change it ended in, unless its view says longer. */
export const dropLingerMs = 2000
/** A sender takes a dropped draft out of its state this long after dropping it (receivers have it by then). */
export const dropClearMs = 300
/**
 * How far behind the sender a receiver plays motion back at most, in ms, and until it knows their line: a packet
 * (`packetMs`) plus room for the network to be uneven, so there's nearly always a sample on either side of the moment
 * shown. On an even line it's less, as little as that takes (`PeerTimeline`).
 */
export const playoutMs = 150
/** So many of the latest packets say how even a line is: some two seconds of them. */
const lineWindow = 20
/** Kept free beside what the slowest of those took: a frame may come a little after its time. */
const lineRoomMs = 10
/** Playback that may come closer does so by this much of the time that passes: too little to be seen. */
const closerBy = 0.15
/** Samples sent before are repeated in the next packet, this many: a receiver takes each time once. */
const overlap = 2
/** Two samples further apart than this aren't joined by a line: the pointer jumps (it rested, or went off the view). */
const snapGapMs = 500
/** The clock gap is the least of this many latest ones (each packet's arrival less its sending time). */
const offsetWindow = 20
/** Motion and draft snapshots further behind the moment shown than this are let go. */
const keepBehindMs = 1000
/** Most snapshots of one draft kept for playback. */
const maxSnapshots = 12
/** A draft bigger than this (as JSON) goes without its body: a view keeps its drafts well under it. */
export const maxDraftChars = 120_000

/**
 * The numbers drafts and runs of motion are given (`Draft.seq`, `Motion.seq`): one count for every publisher in this
 * window, started from the time it was loaded. Receivers keep what they've finished with by number for as long as
 * this awareness client is there, and a note's awareness outlives a publisher (a second pane, a view bound again,
 * a level change): a count per publisher would start at 1 again and have its drafts taken for finished ones.
 */
let lastSeq = Date.now()
const nextSeq = () => ++lastSeq

/** The clock a publisher is timed by: the real one, or a test's. */
export interface PresenceClock {
	/** Now, in ms (any origin; the receivers measure the gap). */
	now(): number
	/** Calls `fn` in `ms`; returns a function that stops it. */
	later(fn: () => void, ms: number): () => void
}

/** The real clock: `performance.now`, which never jumps when the system's time is set. */
export const realPresenceClock: PresenceClock = {
	now: () => performance.now(),
	later(fn, ms) {
		const timer = setTimeout(fn, ms)
		return () => clearTimeout(timer)
	}
}

/** Rounds to hundredths: plenty at any zoom, and short in JSON. */
export const hundredths = (n: number) => Math.round(n * 100) / 100

/* ──────────────────────────────  Sending  ────────────────────────────── */

/** Shares this person's place, pointer motion and draft (`presencePublisher`). */
export interface PresencePublisher {
	/** The place changed in a way the others act on (a selection): it goes at once, with what's waiting. */
	changed(): void
	/**
	 * The pointer is at `values` now (a drawing: world x and y, then the gesture's own numbers), or left the view
	 * (null: goes at once, the place saying so). `newRun`: this sample isn't joined to the last by the others' playback
	 * (it jumps there): a PDF's pointer onto another page, whose coordinates don't run on from the last page's.
	 * Nothing goes while nobody else is there; where it is goes to the first who comes.
	 */
	point(values: readonly number[] | null, options?: { newRun?: boolean }): void
	/**
	 * Something may have come into hand (a gesture started, a text opened): the draft source is read at once, and
	 * a new draft goes at once. While a draft is held the source is read every packet anyway.
	 */
	nudge(): void
	/**
	 * What's in hand changed by a step the others should each see at its own moment (a key typed): read at once, as
	 * `nudge`, and the state it replaces, if no packet carried it, goes with the next packet as a step (`Draft.steps`).
	 * Still one packet every `packetMs`: a packet carries every keystroke since the last, not only the latest.
	 */
	stepped(): void
	/**
	 * What was in hand was committed: `final` goes at once as `dropped`, and is taken out of the state soon after.
	 * `mark`: where the document is with the commit in (`LiveLink.mark`), so receivers can tell it arrived.
	 */
	drop(final: unknown, mark?: DraftMark | null): void
	/** What was in hand was given up: the draft goes at once (cleared). */
	cancel(): void
	/** Takes this person's place, motion and draft away (the view closed, or let go of the note). */
	leave(): void
	/**
	 * This view is the one in use, by something no other call here tells (the keyboard's focus): the pointer over it
	 * (`point`) or something coming into hand (`nudge`) says so by itself. Views of one note on this device share its
	 * awareness, so only one of them writes this person's place and draft: the one last in use. It sends at once.
	 */
	focus(): void
}

/** A publisher as the others on its awareness know it. */
interface Sharer {
	/** Says all it has, at once, as it becomes the one that writes. */
	resend(): void
	/** Another writes from now on: what this one had in hand is gone for the receivers. */
	giveWay(): void
}

/** The publishers on one awareness. */
interface Sharing {
	all: Sharer[]
	/** The one that writes: the one last in use (`focus`), else the first opened. */
	active: Sharer | null
	/**
	 * How the last draft ended, for the next to say if it follows before receivers can have heard (`Draft.last`).
	 * → KEY: kept here, not by each publisher: receivers know one draft of this device, and the next may be another
	 *   publisher's (another pane, or the same view given its link again).
	 */
	ended: { how: NonNullable<Draft['last']>; at: number } | null
}

/**
 * The publishers sharing each awareness (two panes of one note on this device). Those not in use send nothing, and
 * leaving takes nothing of the others' away.
 */
const sharing = new WeakMap<Awareness, Sharing>()

/** What a publisher reads from its view. */
export interface PresenceSource {
	/** The draft kind sent (the view's `Place['kind']`). */
	kind: string
	/**
	 * The place now, as sent under `PLACE_FIELD`.
	 * @param wait - what the note's own properties wait for (`waitsFor`); null too while nobody else is there. A place that says
	 *   less for it is asked for again until it is over
	 * @param isWithheld - something is in hand that isn't sent for now: the pointer rests then, in the place too
	 */
	place(wait: PropertiesWait, isWithheld: boolean): unknown
	/** What's in hand now (a draft's body), or null when there is nothing to show of it. */
	draft(): unknown
	/**
	 * Whether something is in hand though `draft` has nothing to show of it (too much of it, or not changed yet): it goes as a
	 * draft without a body then, for the pointer's motion is what is being made all the same. Optional: without it, `draft` says all.
	 */
	holds?(): boolean
	/**
	 * Whether what is in hand must wait for the note's own properties (`LiveLink.propertiesWait`): what they were sent of it is
	 * then taken away. For `unread`, which mostly passes in a moment, no packet goes at first (`readWithinMs`). It is asked
	 * again with every packet. Optional: without it, everything goes.
	 */
	waitsFor?(): PropertiesWait
	/**
	 * Whether the view's window is left: what is in hand there then rests at once. Only for a view whose drafts may rest
	 * at all (`Draft.rests`).
	 * → GOTCHA: a version that knows no `Draft.rests` hides whatever it hasn't heard of for `draftTimeoutMs`: what it draws, a
	 *   drawing's or a PDF's draft, would blink there. So those say nothing here, and are sent on as before.
	 */
	away?(): boolean
}

/** A draft as this side has it: its number, content and state. */
interface OpenDraft {
	/** Dropped: where the document was with its commit in. */
	mark?: DraftMark
	seq: number
	t: number
	body: unknown
	json: string
	state: Draft['state']
	/** When it was dropped (it's cleared `dropClearMs` after). */
	droppedAt: number
	/** How the draft before it ended, sent with it (`Draft.last`). */
	last?: Draft['last']
	/** States it went through since the last send that the others should each see (`stepped`), oldest first. */
	steps?: { t: number; json: string }[]
	/** `t` of the state last sent: one not sent yet is kept as a step when the next replaces it. */
	sent?: number
}

/**
 * @description A publisher of this person's presence into `awareness`: the place under `PLACE_FIELD`, pointer
 *   samples under `MOTION_FIELD` and what's in hand under `DRAFT_FIELD`, all in one update per send. The pointer
 *   is sampled at most every `sampleMs` and sent at most every `packetMs` (the first after a pause at once); a
 *   draft is read from `source` every packet while held and sent when it changed, or every `heartbeatMs` if not.
 * @param clock - what it's timed by (tests pass their own)
 */
export function presencePublisher(awareness: Awareness, source: PresenceSource, clock: PresenceClock = realPresenceClock): PresencePublisher {
	let shared = sharing.get(awareness)
	if (!shared) sharing.set(awareness, (shared = { all: [], active: null, ended: null }))
	const room = shared
	const me: Sharer = {
		resend() {
			afresh()
			sendNow()
		},
		giveWay() {
			endHeld()
			open = null
			isWithheld = false
			isUnopened = false
			// (Used again, it says where the pointer is by then: the way from before may be of what was in hand.)
			samples = []
			latest = null
			tail = []
			unseen = null
		}
	}
	room.all.push(me)
	// (Not over one in use: a pane opened beside it, or restored after it, says nothing until it is used itself.)
	room.active ??= me
	/** When the last packet went (sender clock), and what it said. */
	let sentAt = -Infinity
	let sentPlace = ''
	let sentDraft = ''
	/** That packet had something to show of what is held. */
	let isPreviewSent = false
	/** When the last packet with motion went. */
	let movedAt = -Infinity
	/** When what is in the last packet was dropped; null when nothing in it is. */
	let dropSentAt: number | null = null
	/** When a packet's time last came, whether or not it had anything to send: the next comes `packetMs` after. */
	let lookedAt = -Infinity
	let stopTimer: (() => void) | null = null
	let left = false

	/** Samples not sent yet, the latest sent ones (repeated: `overlap`), and when the last was taken. */
	let samples: number[][] = []
	let latest: number[] | null = null
	let tail: number[][] = []
	let sampledAt = -Infinity
	let motionSeq = 0
	let moving = false
	/** Where the pointer went while nobody else was there: for the first who comes. */
	let unseen: readonly number[] | null = null

	let open: OpenDraft | null = null
	/** Something is in hand that isn't sent for now (`PresenceSource.waitsFor`). */
	let isWithheld = false
	/** Something came into hand that no packet has looked at yet: `open` is still the one before it, or none. */
	let isUnopened = false
	/** The place last sent says less than it will, as the note's properties wait (`PresenceSource.place`). */
	let isPlaceShort = false
	/** What is in hand now, as a draft says it (`PresenceSource.holds`: without a body); null when nothing is. */
	const inHand = (): { body: unknown } | null => {
		const body = source.draft() ?? null
		return body !== null || source.holds?.() ? { body } : null
	}
	/** What must arrive before what is in hand may go. */
	const waitsFor = (): PropertiesWait => source.waitsFor?.() ?? null
	/** Since when the file is being read with something in hand that the others have; null when it isn't. */
	let readSince: number | null = null
	/**
	 * Whether a packet waits for the file to be read: with something in hand they have, for a moment (`readWithinMs`).
	 * → KEY: every packet carries the whole state, so one sent now, if only for the pointer, would hand what is in hand from
	 *   before to somebody who opened the note just now and isn't known here yet.
	 */
	const isReading = (now: number): boolean => {
		if (!open || waitsFor() !== 'unread') readSince = null
		else readSince ??= now
		return readSince !== null && now - readSince < readWithinMs
	}

	/** How the draft before ended, while the others may not have heard of it: what a draft beginning now says of it. */
	const before = (now: number): Pick<OpenDraft, 'last'> => (room.ended && now - room.ended.at < dropLingerMs ? { last: room.ended.how } : {})
	/** What is held goes without a drop. (Only the one that writes: nobody was sent what another has in hand. Nor does anybody wait for the end of one without a body.) */
	const endHeld = () => {
		if (open?.state === 'held' && open.body !== null && room.active === me) room.ended = { how: { seq: open.seq, givenUp: true }, at: clock.now() }
	}

	/**
	 * Nothing is in hand any more, or it is withheld. The motion that belongs to it goes no more: who may see what's in hand and who
	 * only the pointer may be others. Where the pointer is by now goes, as the start of a run of its own.
	 * → KEY: every way a draft goes comes by here, for a packet without one is the bare pointer's.
	 */
	const letGo = () => {
		if (!open && !isWithheld && !isUnopened) return
		// (After a drop, what waits is the pointer's own again: its gesture's motion went with the drop.)
		if (open?.state !== 'dropped' || isUnopened) {
			const last = latest ?? samples.at(-1)
			samples = last ? [last] : []
			latest = null
			motionSeq = nextSeq()
		}
		tail = []
		open = null
		isWithheld = false
		isUnopened = false
	}
	/**
	 * Looks whether something came into hand, between packets: it may be gone again before the next one.
	 * → KEY: with every sample of the pointer, so that no view has to say it (`nudge`) for its motion to be known as not the bare
	 *   pointer's. A draft held already, or something seen before, isn't asked for again.
	 */
	const seeHand = () => {
		if (open?.state !== 'held' && !isWithheld) isUnopened ||= inHand() !== null
	}

	/** Another view wrote over what this one sent last: all of it is new again, the pointer's run too. */
	const afresh = () => {
		sentPlace = ''
		sentDraft = ''
		moving = false
		// (Begun while another wrote, it is sent only now: what ended since is what it follows.)
		if (open) open = { ...open, last: before(clock.now()).last }
	}
	/** This view is in use: it writes from now on (what it says goes with its next send). */
	const claim = () => {
		if (left || room.active === me) return
		// → KEY: what the other had in hand ends here. Receivers are done with a draft once it is out of the state, so if
		//   that view is used again with it still in hand, it goes as a new one; under its old number it would never show.
		room.active?.giveWay()
		room.active = me
		afresh()
	}

	const draftKey = (d: OpenDraft | null) => (d ? `${d.seq}|${d.state}|${d.t}` : '')
	const opened = (body: unknown, now: number, state: Draft['state'] = 'held'): OpenDraft => ({ seq: nextSeq(), t: Math.round(now), body, json: JSON.stringify(body) ?? 'null', state, droppedAt: now, ...before(now) })

	/**
	 * The open draft's unsent state kept as a step, as it's replaced (`stepped`); the latest `maxSamples` are kept.
	 * Not a state a packet already carried as the body.
	 */
	const keptSteps = (draft: OpenDraft): { t: number; json: string }[] | undefined => {
		if (draft.t === draft.sent) return draft.steps
		return [...(draft.steps ?? []), { t: draft.t, json: draft.json }].slice(-maxSamples)
	}

	/** Whether nobody else is known to be there. Another device of this person's is somebody: it shows this one's pointer too (`peersOf`). */
	const nobody = () => ![...awareness.getStates()].some(([id, state]) => id !== awareness.clientID && !!state)
	/** Until when those not heard from for too long are taken to be there all the same (`onSaidAgain`). */
	let expectedUntil = -Infinity
	/** Whether nobody else is there. */
	const alone = () => nobody() && clock.now() >= expectedUntil

	/**
	 * Reads what's in hand: a draft opens, changes, or (gone without a drop or a cancel) ends.
	 * @param step - a change replaces the state before it as a step of its own (`stepped`), not over it
	 */
	const readDraft = (now: number, step = false) => {
		// (Nobody there: nothing is kept for who comes, for whom it is read again.)
		if (alone()) {
			endHeld()
			letGo()
			// (Nor is where the pointer rests with it: that would be all that whoever comes next is sent of it.)
			isWithheld = inHand() !== null
			return
		}
		if (waitsFor()) {
			endHeld()
			letGo()
			isWithheld = inHand() !== null
			return
		}
		if (open?.state === 'dropped') {
			// (A new gesture straight after the last: its own draft at once. The dropped one is the receivers' to keep.)
			const hand = inHand()
			if (hand) {
				open = opened(hand.body, now)
				isUnopened = false
			} else if (now - open.droppedAt >= dropClearMs) letGo()
			return
		}
		const hand = inHand()
		if (!hand) return letGo()
		const { body } = hand
		isWithheld = false
		isUnopened = false
		const json = JSON.stringify(body) ?? 'null'
		// (From no body to one, it is a draft of its own: receivers play one draft's states in order, and would blink back to nothing.)
		if (!open || (open.body === null && body !== null)) open = opened(body, now)
		else if (json !== open.json) {
			const t = Math.max(Math.round(now), open.t + 1)
			open = { ...open, t, body, json, steps: step ? keptSteps(open) : open.steps }
		}
	}

	/**
	 * Sends what changed (or a heartbeat): one update with every field.
	 * @param read - whether to read what's in hand first (not right after a drop or a cancel: the view may not have
	 *   let go of it yet, and reading it would open it again as a new draft)
	 * @param inRhythm - a packet's time came, and nothing else asks for this: the place alone is only the pointer's then,
	 *   which doesn't go while nobody else is there
	 */
	const send = (read = true, inRhythm = false) => {
		if (left || room.active !== me) return
		const state = awareness.getLocalState()
		if (!state) return
		const now = clock.now()
		if (read) {
			if (isReading(now)) return seeHand()
			readDraft(now)
		}
		if (isWithheld) {
			// (The pointer rests with it: with a pen in hand, its way is the very line. After, a run of its own begins.)
			samples = []
			latest = null
		} else if (latest) {
			samples.push(latest)
			latest = null
		}
		const wait = alone() ? null : waitsFor()
		const place = source.place(wait, isWithheld)
		const placeJson = JSON.stringify(place) ?? 'null'
		isPlaceShort = wait !== null && placeJson !== JSON.stringify(source.place(null, isWithheld))
		// (What they were sent of it before they all went is taken out, so nobody who comes later sees it before what it is by then.)
		const shown = alone() ? null : open
		// → KEY: one without a body is there for the motion beside it, and goes with that alone: no packet for its own sake, and no heartbeat.
		const isBare = shown?.state === 'held' && shown.body === null
		const rests = shown?.state === 'held' && !!source.away && (now - shown.t >= restAfterMs || source.away())
		const draftJson = draftKey(shown) + (rests ? '|rests' : '')
		const beat = !!shown && !isBare && now - sentAt >= (rests ? restBeatMs : heartbeatMs)
		// (What was dropped goes out of the state all the same: whoever comes would be handed it.)
		const isDropOver = dropSentAt !== null && now - dropSentAt >= dropClearMs
		const isPlaceNew = placeJson !== sentPlace && !(inRhythm && alone())
		if (!samples.length && !isPlaceNew && (draftJson === sentDraft || (isBare && !isPreviewSent && !isDropOver)) && !beat) return
		const motion: Motion | null = samples.length ? { seq: motionSeq, at: Math.round(now), samples: [...tail, ...samples].slice(-maxSamples) } : null
		const draft: Draft | null = shown ? { kind: source.kind, seq: shown.seq, t: shown.t, at: Math.round(now), state: shown.state, body: shown.json.length > maxDraftChars ? null : shown.body } : null
		if (draft && shown?.mark) draft.mark = shown.mark
		if (draft && shown?.last) draft.last = shown.last
		if (draft && rests) draft.rests = true
		if (draft && draft.body !== null && shown?.steps?.length) {
			const steps = encodeSteps(shown.steps, shown.json)
			// (Steps that would take the draft past its size go: the others then see this packet's latest only.)
			if (steps.reduce((size, step) => size + step[3].length + 24, shown.json.length) <= maxDraftChars) draft.steps = steps
		}
		if (open) {
			open.steps = undefined
			open.sent = open.t
		}
		tail = [...tail, ...samples].slice(-overlap)
		samples = []
		sentAt = now
		sentPlace = placeJson
		sentDraft = draftJson
		isPreviewSent = draft?.state === 'held' && draft.body !== null
		if (motion) movedAt = now
		dropSentAt = shown?.state === 'dropped' ? shown.droppedAt : null
		awareness.setLocalState({ ...state, [PLACE_FIELD]: place, [MOTION_FIELD]: motion, [DRAFT_FIELD]: draft })
	}

	/** Whether there's anything to look at again in a packet's time (what is in hand, only while somebody is there). */
	const busy = () => samples.length > 0 || latest !== null || ((open !== null || isWithheld || isPlaceShort) && !alone())

	const tick = () => {
		stopTimer = null
		lookedAt = clock.now()
		send(true, true)
		if (busy()) schedule()
	}
	const schedule = () => {
		// (Another view of the note writes now: this one has nothing to send until it is in use again, `focus`.)
		if (stopTimer || left || room.active !== me) return
		stopTimer = clock.later(tick, Math.max(0, Math.max(sentAt, lookedAt) + packetMs - clock.now()))
	}
	/** Sends now, outside the packet rhythm (something the others act on), and keeps the rhythm going after it. */
	const sendNow = (read = true) => {
		stopTimer?.()
		stopTimer = null
		send(read)
		if (busy()) schedule()
	}

	/** Reads what's in hand now (`nudge`, `stepped`): a new draft goes at once if it shows anything; one already open changes with the packets. */
	const look = (step: boolean) => {
		if (left) return
		const now = clock.now()
		if (isReading(now)) {
			seeHand()
			return schedule()
		}
		const before = open?.seq
		readDraft(now, step)
		if (open && open.seq !== before && open.body !== null) sendNow()
		else if (busy()) schedule()
	}

	const point = (values: readonly number[] | null, options?: { newRun?: boolean }) => {
		if (left) return
		const now = clock.now()
		unseen = null
		if (!values) {
			moving = false
			sendNow()
			return
		}
		claim()
		if (alone()) {
			moving = false
			unseen = values
			// (What waits from before they went isn't where it is any more, and may be of what was in hand.)
			samples = []
			latest = null
			return
		}
		seeHand()
		if (!moving || options?.newRun) {
			// (A new run: what's waiting goes with the last one, so no sample crosses from one run to the other.)
			if (moving && (samples.length || latest)) send()
			moving = true
			motionSeq = nextSeq()
			tail = []
		}
		const sample = [Math.round(now), ...values.map(hundredths)]
		// (Sooner than `sampleMs`: kept as the latest, which goes with the next packet.)
		if (now - sampledAt < sampleMs) latest = sample
		else {
			if (latest) samples.push(latest)
			latest = null
			samples.push(sample)
			sampledAt = now
		}
		if (samples.length > maxSamples) samples = samples.slice(-maxSamples)
		// (The first after a pause goes at once; the rest with the packets.)
		// (So does what is in hand and wasn't shown until now, had nothing to show or waited: it doesn't wait after a packet that said only that.)
		const isUnshown = (isWithheld && !waitsFor()) || (open?.state === 'held' && open.body === null)
		if ((isUnshown ? movedAt : stopTimer ? Infinity : Math.max(sentAt, lookedAt)) + packetMs <= now) sendNow()
		else schedule()
	}

	const cancel = () => {
		if (left) return
		// (Begun and ended before a packet looked at it: the motion that waits is of what was in hand all the same.)
		if (!open) isWithheld = true
		else if (open.state === 'dropped') isUnopened = true
		// (Nobody was shown anything of it, and nobody is there: nothing goes.)
		const isToldOf = open !== null || !alone()
		endHeld()
		letGo()
		if (isToldOf) sendNow(false)
	}

	/** Whether nobody was there when anyone last came or went. */
	let wasAlone = nobody()
	/** Those who went: for them this one may have gone as well. */
	const gone = new Set<number>()
	/** Whether somebody of those wasn't heard from any more, rather than went: it may be this device's own line that was down. */
	let isUnheard = false
	// → GOTCHA: not by who is `added`: somebody who went and came back is among the `updated` (y-protocols still knows them).
	const onCame = ({ added, updated, removed }: Record<'added' | 'updated' | 'removed', number[]>, origin: unknown) => {
		const before = wasAlone
		wasAlone = nobody()
		if (removed.length && origin === 'timeout') isUnheard = true
		for (const id of removed) gone.add(id)
		// (Of who went before this view opened, that they are back is told by nobody having been there.)
		const isBack = updated.filter((id) => gone.delete(id)).length > 0 || (before && !wasAlone && !added.length)
		if (room.active !== me) return
		// → KEY: whoever comes is answered with what stands in the state (`live-notes.ts`, after this): not with something in
		//   hand from before what it waits for now.
		const waits = (added.length > 0 || isBack) && !!waitsFor()
		if (waits) {
			endHeld()
			letGo()
		} else if (before === wasAlone && !isBack) return
		// (Nothing else answers who is back: all of it is said again, though nothing of it is new.)
		if (isBack) sentPlace = ''
		// (What is in hand goes to the first who comes, as it is by then.)
		const isPointing = unseen !== null
		if (unseen) point(unseen)
		// (A pointer may go only with the next packet: what must wait is taken out before they are answered.)
		if (!isPointing || waits) sendNow()
	}
	awareness.on('change', onCame)

	/** What this device said last of itself. */
	let said = awareness.getLocalState()
	/**
	 * This device's state is said again as it stands: the note is open again after its line was down (or a while has
	 * passed). Two things may have changed that nothing told of.
	 * → KEY: before it goes out (that's after the current task): what is in hand in it is from before the line broke, when
	 *   what it waits for now may not have been there yet.
	 * → NOTE: those not heard from meanwhile may never have missed this device, and then don't answer. They are taken to be
	 *   there until each has said so by itself, which a device does every 15 seconds.
	 */
	const onSaidAgain = ({ updated }: Record<'updated', number[]>) => {
		if (!updated.includes(awareness.clientID)) return
		const now = awareness.getLocalState()
		const isAgain = now === said
		said = now
		if (!isAgain || room.active !== me) return
		const expects = isUnheard && nobody()
		isUnheard = false
		if (expects) expectedUntil = clock.now() + saidWithinMs
		const waits = !!waitsFor()
		if (waits) {
			endHeld()
			letGo()
		}
		if (waits || expects) sendNow()
	}
	awareness.on('update', onSaidAgain)

	return {
		changed: () => sendNow(),
		point,
		nudge() {
			claim()
			look(false)
		},
		stepped() {
			look(true)
		},
		drop(final, mark) {
			if (left) return
			// (Another view writes: the others were shown nothing of this, and it is in the note.)
			if (room.active !== me) return letGo()
			// (Not even as it ended: it goes with the note.)
			if (alone() || waitsFor()) return cancel()
			const now = clock.now()
			const json = JSON.stringify(final) ?? 'null'
			isWithheld = false
			isUnopened = false
			if (open?.body === null) open = null
			// (The last keys typed before the commit, if no packet carried them yet, go with it as steps.)
			const steps = open && open.json !== json ? keptSteps(open) : open?.steps
			open = { ...(open ?? opened(final, now)), t: Math.max(Math.round(now), (open?.t ?? 0) + 1), body: final, json, state: 'dropped', droppedAt: now, steps }
			// (One that names nothing is no mark to a receiver, `markOf`: it goes by what the view shows.)
			if (mark) open.mark = mark
			room.ended = { how: mark ? { seq: open.seq, mark } : { seq: open.seq }, at: now }
			sendNow(false)
		},
		cancel,
		leave() {
			if (left) return
			endHeld()
			left = true
			awareness.off('change', onCame)
			awareness.off('update', onSaidAgain)
			stopTimer?.()
			stopTimer = null
			samples = []
			latest = null
			open = null
			room.all = room.all.filter((other) => other !== me)
			if (room.active !== me) return
			room.active = room.all.at(-1) ?? null
			// Another view of the note stays: it says where this person is now, in one update.
			if (room.active) return room.active.resend()
			// (The awareness may already be gone with the link: then there's nothing to take back.)
			const state = awareness.getLocalState()
			if (state) awareness.setLocalState({ ...state, [PLACE_FIELD]: null, [MOTION_FIELD]: null, [DRAFT_FIELD]: null })
		},
		focus() {
			if (left || room.active === me) return
			claim()
			sendNow()
		}
	}
}

/* ──────────────────────────────  Receiving  ────────────────────────────── */

/** One pointer sample as kept: its run, when (sender clock), and its values. */
interface Sample {
	seq: number
	t: number
	v: number[]
}

/** A draft as played back now. */
export interface DraftFrame {
	/** Its number (`Draft.seq`): what `settle` takes. */
	seq: number
	/** The snapshot shown now, or null when playback hasn't reached its first yet (it's on its way). */
	draft: Draft | null
	/** The snapshot after it, to tween towards (null: none yet, or a dropped draft's last). */
	next: Draft | null
	/** How far from `draft` to `next` playback is, 0 to 1. */
	f: number
	/** The newest snapshot of it: what a dropped draft ended as, for telling whether its change arrived. */
	newest: Draft
	/** Dropped, and kept until the view sees its change arrive (`settle`) or `dropLingerMs` passes. */
	lingering: boolean
}

/** One other person as played back now. */
export interface PeerFrame {
	peer: Peer
	/** Their pointer's values, interpolated (null: no motion seen yet; the place's pointer then). */
	point: number[] | null
	/** What they have in hand, and what they dropped whose change hasn't been seen yet. */
	drafts: DraftFrame[]
}

/** @description Values `f` of the way from `a` to `b`; past the shorter's end, the values of whichever has them. */
export function lerpValues(a: readonly number[], b: readonly number[], f: number): number[] {
	const out: number[] = []
	const n = Math.max(a.length, b.length)
	for (let i = 0; i < n; i++) {
		if (i < a.length && i < b.length) out.push(a[i] + (b[i] - a[i]) * f)
		else out.push(i < b.length ? b[i] : a[i])
	}
	return out
}

/**
 * One other person's motion and drafts as received, played back a little behind their clock (`playoutMs`) as mapped onto
 * this one. The map is the usual one-way-delay estimate: the least of the latest arrivals less their sending
 * times, which is the network's quickest trip plus the two clocks' difference.
 */
export class PeerTimeline {
	#gaps: number[] = []
	#gap = 0
	/** How far behind playback had to be for each of the latest packets, so as not to run out before it came. */
	#needs: number[] = []
	/** How far behind it is now, and the moment of theirs shown last, at which time here. */
	#behind = playoutMs
	#shown = { now: -Infinity, at: -Infinity }
	#lastAt = -Infinity
	/** When anything from them last arrived (this side's clock). */
	#heard = -Infinity
	#samples: Sample[] = []
	/** The snapshots of the draft in hand now, by time. */
	#held: Draft[] = []
	/** Dropped drafts waiting for their change, by number: their snapshots, and when the drop was seen. */
	#lingering = new Map<number, { snapshots: Draft[]; since: number }>()
	/** Drafts finished with (settled, timed out, given up): not taken in again while their sender re-sends them. */
	#finished = new Set<number>()

	/** @param lingerMs - how long a dropped draft waits for its change at most */
	constructor(private readonly lingerMs = dropLingerMs) {}

	/** @description What arrived from them at `now` (this side's clock). */
	take(now: number, peer: Pick<Peer, 'motion' | 'draft'>): void {
		// (Not heard from in a while: what was held was hidden, and isn't kept as dropped if something else follows.)
		const quiet = now - this.#heard > this.#timeout
		this.#heard = now
		const at = Math.max(peer.motion?.at ?? -Infinity, peer.draft?.at ?? -Infinity)
		if (Number.isFinite(at)) {
			// Their clock went back a long way: another session of theirs (a reload). Nothing of before applies.
			if (at < this.#lastAt - 5000) this.#reset()
			const before = this.#lastAt
			this.#lastAt = Math.max(before, at)
			this.#gaps.push(now - at)
			if (this.#gaps.length > offsetWindow) this.#gaps.shift()
			this.#gap = Math.min(...this.#gaps)
			// (Until this one came, there was nothing newer than the one before. After a rest that says nothing of the line.)
			if (at > before && at - before < snapGapMs / 2) {
				this.#needs.push(now - this.#gap - before)
				if (this.#needs.length > lineWindow) this.#needs.shift()
			}
		}
		if (peer.motion) this.#takeMotion(peer.motion)
		this.#takeDraft(now, peer.draft ?? null, quiet)
	}

	#reset() {
		this.#gaps = []
		this.#needs = []
		this.#behind = playoutMs
		this.#shown = { now: -Infinity, at: -Infinity }
		this.#lastAt = -Infinity
		this.#samples = []
		this.#held = []
		this.#lingering.clear()
		this.#finished.clear()
	}

	#takeMotion(motion: Motion) {
		const last = this.#samples.at(-1)
		for (const [t, ...v] of motion.samples) {
			if (last && t <= last.t && motion.seq === last.seq) continue
			if (this.#samples.some((s) => s.t === t)) continue
			this.#samples.push({ seq: motion.seq, t, v })
		}
		this.#samples.sort((a, b) => a.t - b.t)
	}

	#takeDraft(now: number, draft: Draft | null, quiet: boolean) {
		const current = this.#held.at(-1)
		if (!draft) {
			// Given up (or a heartbeat lost to a newer state without one): gone at once.
			if (current) this.#finished.add(current.seq)
			this.#held = []
			return
		}
		if (this.#finished.has(draft.seq) || this.#lingering.has(draft.seq)) return
		if (current && current.seq !== draft.seq) {
			// A new draft before word of how the last ended (its drop went out with a state overwritten before it was sent):
			// as this one says (`Draft.last`), or else kept as dropped, which costs at most `dropLingerMs` of a preview that's
			// already in the note.
			// Not one hidden by a silence (it may have been given up meanwhile): that goes.
			const last = draft.last?.seq === current.seq ? draft.last : null
			if (quiet || last?.givenUp) this.#finished.add(current.seq)
			else {
				const snapshots = last?.mark ? [...this.#held.slice(0, -1), { ...current, mark: last.mark }] : this.#held
				this.#lingering.set(current.seq, { snapshots, since: now })
			}
			this.#held = []
		}
		// The states it went through since the last packet (keys typed): each a snapshot of its own, shown at its time.
		for (const step of draftSteps(draft)) this.#keep({ kind: draft.kind, seq: draft.seq, t: step.t, at: draft.at, state: 'held', body: step.body })
		if (draft.state === 'dropped') {
			this.#lingering.set(draft.seq, { snapshots: [...this.#held.filter((d) => d.t < draft.t), draft], since: now })
			this.#held = []
			return
		}
		this.#keep(draft)
	}

	/** One held snapshot kept for playback, after those before it (one of the same time replaces it; an older is dropped). */
	#keep(draft: Draft) {
		const last = this.#held.at(-1)
		if (last && last.t === draft.t) this.#held[this.#held.length - 1] = draft
		else if (!last || draft.t > last.t) this.#held.push(draft)
		if (this.#held.length > maxSnapshots) this.#held = this.#held.slice(-maxSnapshots)
	}

	/** How long the draft in hand is shown without a word from them. */
	get #timeout(): number {
		return this.#held.at(-1)?.rests ? restTimeoutMs : draftTimeoutMs
	}

	/**
	 * The moment of theirs shown at `now` (their clock): as close to theirs as their line allows, and never earlier than what was
	 * shown already, unless their clock stood. It comes closer little by little, and falls behind at once when a packet takes longer.
	 */
	#shownAt(now: number): number {
		const needed = this.#needs.length < 3 ? playoutMs : Math.min(playoutMs, Math.max(...this.#needs) + lineRoomMs)
		const passed = Math.max(0, now - this.#shown.now)
		this.#behind = needed >= this.#behind ? needed : Math.max(needed, this.#behind - passed * closerBy)
		const at = now - this.#gap - this.#behind
		// (A clock of theirs that stood, as their computer slept, stays far behind what was shown: it goes on from there then.)
		this.#shown = { now, at: this.#shown.at - at > snapGapMs ? at : Math.max(this.#shown.at, at) }
		return this.#shown.at
	}

	/** @description Their pointer's values at `now`, interpolated; null when no motion has come. */
	pointAt(now: number): number[] | null {
		const samples = this.#samples
		if (!samples.length) return null
		const at = this.#shownAt(now)
		// (What's long played is let go, keeping the last before the moment shown.)
		let behind = 0
		while (behind < samples.length - 1 && samples[behind + 1].t < at - keepBehindMs) behind++
		if (behind) samples.splice(0, behind)
		const next = samples.findIndex((s) => s.t > at)
		if (next === -1) return [...samples[samples.length - 1].v]
		if (next === 0) return [...samples[0].v]
		const a = samples[next - 1]
		const b = samples[next]
		// (A new run, or a long rest: it jumps when the moment comes, rather than sliding across the gap.)
		if (a.seq !== b.seq || b.t - a.t > snapGapMs) return [...a.v]
		return lerpValues(a.v, b.v, (at - a.t) / (b.t - a.t))
	}

	/** @description Their drafts as shown at `now`: the one in hand and any dropped ones still waiting. */
	draftsAt(now: number): DraftFrame[] {
		const at = this.#shownAt(now)
		const frames: DraftFrame[] = []
		for (const [seq, linger] of this.#lingering) {
			if (now - linger.since > this.lingerMs) {
				this.#lingering.delete(seq)
				this.#finished.add(seq)
				continue
			}
			frames.push({ ...frameOf(linger.snapshots, at), seq, lingering: true })
		}
		const held = this.#held
		if (held.length) {
			// Not heard of in a while: they went away mid-gesture, or the network stalled. Hidden, not finished with: if
			// they're heard from again with it still in hand, it shows again.
			if (now - this.#heard <= this.#timeout) {
				let behind = 0
				while (behind < held.length - 1 && held[behind + 1].t < at - keepBehindMs) behind++
				if (behind) held.splice(0, behind)
				frames.push({ ...frameOf(held, at), seq: held[0].seq, lingering: false })
			}
		}
		return frames
	}

	/** @description The change a dropped draft ended in arrived: it's no longer shown. */
	settle(seq: number): void {
		this.#lingering.delete(seq)
		this.#finished.add(seq)
	}

	/**
	 * @description Whether playback at `now` will still change by itself: motion or snapshots ahead of the moment
	 *   shown, or dropped drafts waiting. (A held draft that doesn't change only needs looking at when it times out:
	 *   `quietUntil`.)
	 */
	busy(now: number): boolean {
		const at = this.#shownAt(now)
		if (this.#lingering.size) return true
		if ((this.#samples.at(-1)?.t ?? -Infinity) > at) return true
		return (this.#held.at(-1)?.t ?? -Infinity) > at
	}

	/**
	 * @description When a held draft, if nothing more arrives, times out (this side's clock); null with none held, or
	 *   one already timed out at `now` (hidden until they're heard from again).
	 */
	quietUntil(now: number): number | null {
		const until = this.#heard + this.#timeout
		return this.#held.length && until >= now ? until : null
	}
}

/** A draft's snapshots as shown at `at` (their clock). */
function frameOf(snapshots: readonly Draft[], at: number): Omit<DraftFrame, 'seq' | 'lingering'> {
	const newest = snapshots[snapshots.length - 1]
	const next = snapshots.findIndex((d) => d.t > at)
	if (next === 0) return { draft: null, next: null, f: 0, newest }
	if (next === -1) return { draft: newest, next: null, f: 0, newest }
	const a = snapshots[next - 1]
	const b = snapshots[next]
	return { draft: a, next: b, f: b.t > a.t ? Math.min(1, Math.max(0, (at - a.t) / (b.t - a.t))) : 1, newest }
}

/** What playback is timed by: the real clock and the display's frames, or a test's. */
export interface PlaybackClock {
	/** Now, in ms. */
	now(): number
	/** Calls `fn` on the next frame drawn; returns a function that stops it. */
	frame(fn: () => void): () => void
	/** Calls `fn` in `ms`; returns a function that stops it. */
	later(fn: () => void, ms: number): () => void
}

/** The real clock and frames. */
export const realPlaybackClock: PlaybackClock = {
	now: () => performance.now(),
	frame(fn) {
		const id = requestAnimationFrame(fn)
		return () => cancelAnimationFrame(id)
	},
	later(fn, ms) {
		const timer = setTimeout(fn, ms)
		return () => clearTimeout(timer)
	}
}

/**
 * Plays everyone else in a note back (`PeerTimeline` per person): `onFrame` gets them all as they are now, at
 * once and then on every frame while anything moves, and again when anyone joins, changes or leaves. Frames stop
 * when everything has settled, so a still room costs nothing.
 */
export class PeerPlayback {
	#timelines = new Map<number, PeerTimeline>()
	#stopFrame: (() => void) | null = null
	#stopLater: (() => void) | null = null
	#stopped = false
	/** Everyone else, as of the latest update (read again only when the awareness changes, not every frame). */
	#peers: Peer[] = []
	/** People whose drafts the view couldn't draw: left out (their pointer still shown) until they send something new. */
	#refused = new Set<number>()
	readonly #onUpdate: (change: { added: number[]; updated: number[]; removed: number[] }) => void

	constructor(
		private readonly awareness: Awareness,
		private readonly onFrame: (frames: PeerFrame[]) => void,
		private readonly clock: PlaybackClock = realPlaybackClock,
		private readonly lingerMs = dropLingerMs
	) {
		this.#onUpdate = ({ added, updated, removed }) => {
			const now = this.clock.now()
			const own = this.awareness.clientID
			const states = this.awareness.getStates()
			let theirs = false
			for (const id of [...added, ...updated]) {
				if (id === own) continue
				const state = states.get(id)
				if (!state) continue
				theirs = true
				let timeline = this.#timelines.get(id)
				if (!timeline) this.#timelines.set(id, (timeline = new PeerTimeline(this.lingerMs)))
				timeline.take(now, peerOf(id, state))
				// (Something new from them: drawn again, even if what they sent before couldn't be.)
				this.#refused.delete(id)
			}
			for (const id of removed) {
				if (id === own) continue
				theirs = true
				this.#timelines.delete(id)
				this.#refused.delete(id)
			}
			if (!theirs) return
			this.#peers = peersOf(this.awareness)
			this.render()
		}
		awareness.on('update', this.#onUpdate)
		for (const [id, state] of awareness.getStates()) {
			if (id === awareness.clientID || !state) continue
			const timeline = new PeerTimeline(this.lingerMs)
			timeline.take(this.clock.now(), peerOf(id, state))
			this.#timelines.set(id, timeline)
		}
		this.#peers = peersOf(awareness)
		this.render()
	}

	/** @description The change a dropped draft of `peer`'s ended in arrived (`PeerTimeline.settle`). */
	settle(peer: number, seq: number): void {
		this.#timelines.get(peer)?.settle(seq)
	}

	/** @description Gives `onFrame` everyone as now, and keeps frames coming while anything moves. */
	render(): void {
		if (this.#stopped) return
		const now = this.clock.now()
		const frames: PeerFrame[] = []
		for (const peer of this.#peers) {
			const timeline = this.#timelines.get(peer.id)
			const drafts = this.#refused.has(peer.id) ? [] : (timeline?.draftsAt(now) ?? [])
			frames.push({ peer, point: timeline?.pointAt(now) ?? null, drafts })
		}
		try {
			this.#show(frames)
		} finally {
			// (Whatever happened, playback goes on: a frame that failed must not stop everyone else's.)
			this.#next(now)
		}
	}

	/**
	 * Hands the frames to the view. A draft it can't draw (another device's, so nothing this side controls) is
	 * that person's alone: it's found by trying each person's on their own, reported once, and left out until they
	 * send something new; everyone else is drawn as usual.
	 */
	#show(frames: PeerFrame[]) {
		try {
			this.onFrame(frames)
			return
		} catch (error) {
			for (const frame of frames) {
				if (!frame.drafts.length) continue
				try {
					this.onFrame([frame])
				} catch {
					this.#refused.add(frame.peer.id)
					// REPORT: another device's draft broke the view; theirs is left out, the rest go on.
					console.error(`[Oxidian] Live presence: what ${frame.peer.name} has in hand couldn't be shown, so it's left out`, error)
				}
			}
		}
		this.onFrame(frames.map((frame) => (this.#refused.has(frame.peer.id) ? { ...frame, drafts: [] } : frame)))
	}

	#next(now: number) {
		this.#stopLater?.()
		this.#stopLater = null
		const timelines = [...this.#timelines.values()]
		if (timelines.some((t) => t.busy(now))) {
			this.#stopFrame ??= this.clock.frame(() => {
				this.#stopFrame = null
				this.render()
			})
			return
		}
		const quiet = timelines.map((t) => t.quietUntil(now)).filter((at): at is number => at !== null)
		if (quiet.length) this.#stopLater = this.clock.later(() => this.render(), Math.max(0, Math.min(...quiet) - now) + 1)
	}

	/** @description Stops following the note. */
	stop(): void {
		this.#stopped = true
		this.awareness.off('update', this.#onUpdate)
		this.#stopFrame?.()
		this.#stopLater?.()
		this.#timelines.clear()
	}
}
