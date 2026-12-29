/*
	──────────────────────────────
	   A drawing's live presence
	──────────────────────────────
	What the drawing editor runs while its note is bound live: this person's place, pointer and draft going out
	(`presencePublisher`), and everyone else played back (`PeerPlayback`) as people to draw (`playedPeers`) and
	previews to lay over the drawing (`previewsOf`). Kept out of `Drawing.svelte`, which only tells it what
	happens and draws what it hands back, so the two-device tests run exactly this.

	→ KEY: in a host's space (`DrawingHost.shared`, a PDF) everything travels in that space, and a move as the
	  elements moved; in a drawing's own, world coordinates, a move as an anchor and an offset that rides the
	  pointer's samples.
*/

import type { Awareness } from 'y-protocols/awareness'
import { PeerPlayback, presencePublisher, realPlaybackClock, realPresenceClock, type PlaybackClock, type PresenceClock, type PresencePublisher } from '../../shared/live-presence'
import type { Peer, PropertiesWait } from '../../shared/live-view'
import type { Point } from './geometry'
import { DraftHandoff, previewsOf, sentBody, type HeldDraft, type Preview } from './live-drafts'
import type { DrawingElement } from './model'
import { placeOut, playedPeers, worldSpace, type SharedSpace } from './presence'

/** What the presence reads from the editor. */
export interface PresenceView {
	/** The selected elements' ids. */
	selected(): Iterable<string>
	/** What this person has in hand now, in world coordinates (`inHand` in the editor), or null. */
	inHand(): HeldDraft | null
	/** Whether they have something in hand, also when `inHand` has nothing to show of it (`PresenceSource.holds`). */
	holds?(): boolean
	/** The note's elements as this side has them (never previews): what previews are laid over. */
	elements(): readonly DrawingElement[]
	/** What the note's own properties wait for: what is in hand comes after them (`propertiesWaitOf`). */
	waitsFor(): PropertiesWait
}

/** The clocks it runs on: the real ones, or a test's. */
export interface PresenceClocks {
	sending: PresenceClock
	playing: PlaybackClock
}

/** One editor's presence in a live note (see the file's note). */
export class DrawingPresence {
	readonly space: SharedSpace
	readonly #publisher: PresencePublisher
	readonly #playback: PeerPlayback
	readonly #handoff = new DraftHandoff()
	#pointer: Point | null = null
	/** The first value last sent for the pointer in a host's space (a PDF's page): a change starts a new run. */
	#run: number | null = null

	/**
	 * @param show - everyone else, as drawn now, and their previews: at once, then on every frame while anything
	 *   moves, and again whenever anyone changes
	 */
	constructor(
		awareness: Awareness,
		private readonly view: PresenceView,
		show: (peers: Peer[], previews: Preview[]) => void,
		space: SharedSpace = worldSpace,
		clocks: PresenceClocks = { sending: realPresenceClock, playing: realPlaybackClock }
	) {
		this.space = space
		this.#publisher = presencePublisher(
			awareness,
			{
				kind: space.kind,
				place: (wait, isWithheld) => placeOut(space, isWithheld ? null : this.#pointer, space.keepsMarks?.() || (wait === 'unsent' && space !== worldSpace) ? [] : view.selected()),
				draft: () => {
					const body = view.inHand()
					return body ? sentBody(body, space) : null
				},
				holds: () => !!view.holds?.(),
				// (What stays on this device waits for good.)
				waitsFor: () => (space.keepsMarks?.() ? 'unsent' : view.waitsFor())
			},
			clocks.sending
		)
		this.#playback = new PeerPlayback(
			awareness,
			(frames) => show(playedPeers(frames, space), previewsOf(frames, view.elements(), this.#handoff, (peer, seq) => this.#playback.settle(peer, seq), space)),
			clocks.playing,
			space.lingerMs
		)
	}

	/**
	 * @description The pointer is at `world` over the canvas (null: off it). `offset`: how far a move in hand has
	 *   moved (snapped), which rides the sample in a drawing's own space.
	 */
	point(world: Point | null, offset: { dx: number; dy: number } | null = null): void {
		this.#pointer = world
		const values = world ? (this.space === worldSpace ? (offset ? [world.x, world.y, offset.dx, offset.dy] : [world.x, world.y]) : this.space.pointOut(world)) : null
		if (!values) {
			this.#run = null
			this.#publisher.point(null)
			return
		}
		const newRun = this.space !== worldSpace && this.#run !== null && values[0] !== this.#run
		this.#run = values[0]
		this.#publisher.point(values, { newRun })
	}

	/** @description The selection changed: it goes at once. */
	changed(): void {
		this.#publisher.changed()
	}

	/** @description Something may have come into hand (a press, a text opened): looked at at once. */
	nudge(): void {
		this.#publisher.nudge()
	}

	/** @description What was in hand was committed, ending as `final`. */
	drop(final: HeldDraft): void {
		this.#publisher.drop(sentBody(final, this.space))
	}

	/** @description What was in hand was given up (nothing was committed). */
	cancel(): void {
		this.#publisher.cancel()
	}

	/** @description Takes this person's presence away and stops following the others. */
	leave(): void {
		this.#publisher.leave()
		this.#playback.stop()
	}
}
