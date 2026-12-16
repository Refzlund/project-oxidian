/*
	──────────────────────────────
	   Presence in a live sheet
	──────────────────────────────
	While the spreadsheet is bound live (`session.live`), this person's place goes to everyone who has the
	note open, and everyone else's comes back as `peers`, for the grid and the tabs to draw (`presence.ts`).

	→ KEY: the place is written on every change of tab, selection or edit, skipped when it is the same as the
	  last one written; the sync engine throttles what actually goes out (`LIMITS.awarenessMs`).
	→ GOTCHA: the awareness may be shared with other views of the same note on this device (a Markdown editor
	  uses its `cursor` field), so letting go of it clears this view's place rather than the whole state.
*/

import { peersOf, PLACE_FIELD, type Peer } from '../../shared/live-view'
import { placeOf } from './presence'
import type { SheetSession } from './session.svelte'

/** Who else is in a live spreadsheet, and this person's place sent to them; `stop` when the sheet is no longer shown. */
export class SheetPresence {
	/** Everyone else in the note now, re-read whenever someone's state changes; empty while not bound live. */
	peers: Peer[] = $state.raw([])
	readonly #stop: () => void

	/**
	 * @param session - the spreadsheet shown, read for its live link, tab, selection and edit
	 */
	constructor(session: SheetSession) {
		// (A root of its own: made from a component, it is stopped with it, and a test can make one outside any.)
		this.#stop = $effect.root(() => {
			$effect(() => this.#follow(session))
			$effect(() => this.#publish(session))
		})
	}

	/** Stops following and sending; the place already sent stays until the link is let go. */
	stop() {
		this.#stop()
	}

	/** Keeps `peers` up to date with the link's awareness; returns what stops listening. */
	#follow(session: SheetSession): (() => void) | undefined {
		const awareness = session.live?.awareness
		if (!awareness) {
			this.peers = []
			return
		}
		const read = () => (this.peers = peersOf(awareness))
		read()
		// (Only someone else's change: this view's own place going out changes nothing drawn.)
		const changed = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
			if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID)) read()
		}
		awareness.on('change', changed)
		return () => awareness.off('change', changed)
	}

	/** Sends this person's place over the link while there is one; returns what clears it when the link goes. */
	#publish(session: SheetSession): (() => void) | undefined {
		const live = session.live
		if (!live) return
		const awareness = live.awareness
		let sent = ''
		// (Nested, so a new place doesn't run the clearing below: only a new link, or none, does.)
		$effect(() => {
			const place = placeOf(session)
			const key = JSON.stringify(place)
			if (key === sent) return
			sent = key
			awareness.setLocalStateField(PLACE_FIELD, place)
		})
		return () => {
			// (A destroyed awareness has no local state, and nothing to clear.)
			if (awareness.getLocalState() !== null) awareness.setLocalStateField(PLACE_FIELD, null)
		}
	}
}
