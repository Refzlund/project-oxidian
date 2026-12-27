/*
	──────────────────────────────
	   Presence in a live sheet
	──────────────────────────────
	While the spreadsheet is bound live (`session.live`), this person's place and what they are typing go to everyone
	who has the note open, and everyone else's come back: `peers`, for the grid and the tabs to draw (`presence.ts`),
	and `typing`, their texts as they type them (`typing-previews.ts`). Sent and played back by the presence drawings
	and PDFs share (`shared/live-presence.ts`).

	→ KEY: what is typed goes out as a draft beside the note, never in it. Committed, it is dropped with where the document
	  is with the commit in (`LiveLink.mark`), so the others keep the text until they have the change; given up (Escape,
	  nothing changed, the edit ended by a change arriving), it is taken away at once.
	→ KEY: a commit made while this device holds its sends for a change of rows being agreed (`barrier.ts`) isn't in the
	  document yet. Its text stays in hand (`#committed`) until it is, and is dropped then, so it neither goes nor stays
	  at the others before the change can come.
	→ KEY: the place is written on every change of tab, selection or edit, skipped when it is the same as the
	  last one written; the sync engine throttles what actually goes out (`LIMITS.awarenessMs`).
	→ GOTCHA: the awareness may be shared with other views of the same note on this device (another pane, a Markdown
	  editor's cursor). Only the pane in use writes this person's place (`focus`), and letting go clears it only when no
	  other pane of the note stays.
*/

import { untrack } from 'svelte'
import { PeerPlayback, presencePublisher, realPlaybackClock, realPresenceClock, type PeerFrame, type PlaybackClock, type PresenceClock, type PresencePublisher } from '../../shared/live-presence'
import { peersOf, propertiesWaitOf, type LiveLink, type Peer } from '../../shared/live-view'
import type { Spreadsheet } from './model'
import { placeOf } from './presence'
import type { SheetSession } from './session.svelte'
import { typingDraft, type TypingDraft } from './typing-draft'
import { keepVersionMs } from './typing-place'
import { TypingPreviews, type TypingPreview } from './typing-previews'

/** The clocks it runs on: the real ones, or a test's. */
export interface SheetPresenceClocks {
	sending: PresenceClock
	playing: PlaybackClock
}

/** How often a commit held back is looked at again, in ms (`#committed`). */
const committedLookMs = 50
/** The longest a commit held back is waited for: longer than one wait of this device's for another's change (`holdWait`). */
const committedWaitMs = 8000

/** Who else is in a live spreadsheet and what they type, and this person's sent to them; `stop` when the sheet goes. */
export class SheetPresence {
	/** Everyone else in the note now, re-read whenever someone's state changes; empty while not bound live. */
	peers: Peer[] = $state.raw([])
	/** What everyone else is typing, each over the cell it certainly is in; empty while not bound live. */
	typing: TypingPreview[] = $state.raw([])

	readonly #session: SheetSession
	readonly #clocks: SheetPresenceClocks
	readonly #stop: () => void
	#link: LiveLink | null = null
	#publisher: PresencePublisher | null = null
	#playback: PeerPlayback | null = null
	#previews: TypingPreviews | null = null
	/** The previews last set, as JSON: set again only when they change. */
	#shown = '[]'

	/** The edit open here, as last told (`#typingNow`). */
	#open: number | null = null
	/**
	 * The edit last committed, until it is told (`#typingNow`): its draft as it was written, in the grid it was typed in.
	 * (Made later, its row could be read in a sheet that changed meanwhile.)
	 */
	#written: { id: number | undefined; draft: TypingDraft } | null = null
	/** A committed text not in the document yet (see the section note), and when to stop waiting for that. */
	#committed: { draft: TypingDraft; until: number } | null = null
	/** Stops the next look at `#committed`; at what `#previews` can forget. */
	#stopLook: (() => void) | null = null
	#stopForget: (() => void) | null = null

	/**
	 * @param session - the spreadsheet shown, read for its live link, tab, selection and edit
	 * @param clocks - what it is timed by (tests pass their own)
	 * @param windowInUse - whether the window this pane is in has the focus: each window remembers a focused element of its
	 *   own, so with the note open in two, both panes' `hasFocus` say yes
	 */
	constructor(session: SheetSession, clocks: SheetPresenceClocks = { sending: realPresenceClock, playing: realPlaybackClock }, windowInUse: () => boolean = () => true) {
		this.#session = session
		this.#clocks = clocks
		// (A root of its own: made from a component, it is stopped with it, and a test can make one outside any.)
		this.#stop = $effect.root(() => {
			$effect(() => {
				const link = session.live
				return untrack(() => this.#bind(link, windowInUse))
			})
			$effect(() => this.#follow(session))
			// → GOTCHA: before the place's: the place going out as an edit closes reads what is in hand, and would find it gone
			//   without a word before it is dropped or given up here.
			$effect(() => {
				const open = session.editing?.id ?? null
				void session.live
				untrack(() => this.#typingNow(open))
			})
			$effect(() => {
				void session.editing?.text
				// (Each key a step of its own, so the others see every one at its moment.)
				untrack(() => session.editing && this.#publisher?.stepped())
			})
			// → GOTCHA: told when the place itself changed, not whatever it is read from: each key typed changes the edit, and
			//   a place told goes at once, so every key would go as an update of its own.
			const place = $derived(JSON.stringify(placeOf(session)))
			let told: string | null = null
			$effect(() => {
				void session.live
				// (Read as a condition: a bare `void place` is dropped by a TypeScript compiler as doing nothing.)
				if (!place) return
				const moved = told !== null && told !== place
				told = place
				untrack(() => {
					// → GOTCHA: after "Split right" Obsidian gives the new pane the focus by itself, with no press or key to say so
					//   (`focus`): moving in it with the arrow keys was shown to nobody. A cell chosen by a change from elsewhere,
					//   in a pane beside the one in use, or in another window, claims nothing: what is typed in the one in use
					//   would be gone for the others.
					if (moved && session.hasFocus() && windowInUse()) this.#publisher?.focus()
					this.#publisher?.changed()
				})
			})
		})
	}

	/** @description This pane is the one in use: it writes this person's place, not another pane of the note here. */
	focus(): void {
		this.#publisher?.focus()
	}

	/** Stops following and sending; this pane's place and text are taken away. */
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
		// (Only someone else's change: this view's own place and text going out change nothing drawn.)
		const changed = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
			if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID)) read()
		}
		awareness.on('change', changed)
		return () => awareness.off('change', changed)
	}

	/** Sends and plays back over `link` until it goes; returns what lets it go. */
	#bind(link: LiveLink | null, windowInUse: () => boolean): (() => void) | undefined {
		if (!link) return
		const session = this.#session
		const previews = new TypingPreviews(session.spreadsheet)
		this.#link = link
		this.#previews = previews
		this.#publisher = presencePublisher(link.awareness, { kind: 'sheet', place: () => placeOf(session), draft: () => this.#inHand(), waitsFor: () => propertiesWaitOf(link), away: () => !windowInUse() }, this.#clocks.sending)
		const playback = new PeerPlayback(link.awareness, (frames) => this.#show(previews, frames), this.#clocks.playing)
		this.#playback = playback

		session.onWriting = (edit) => (this.#written = { id: edit.id, draft: typingDraft(session.spreadsheet, edit) })
		session.onReplaced = (_, after) => this.#replaced(after)
		return () => {
			session.onWriting = session.onReplaced = null
			this.#stopLook?.()
			this.#stopForget?.()
			this.#stopLook = this.#stopForget = null
			this.#open = this.#written = this.#committed = null
			playback.stop()
			this.#publisher?.leave()
			this.#publisher = this.#playback = this.#previews = this.#link = null
			this.typing = []
			this.#shown = '[]'
		}
	}

	/**
	 * What is in hand now: the text being typed, or one committed that isn't in the document yet. (A reader never has
	 * any: the session starts no edit, and ends one when the note becomes read only.)
	 */
	#inHand(): TypingDraft | null {
		const { editing, spreadsheet } = this.#session
		return editing ? typingDraft(spreadsheet, editing) : (this.#committed?.draft ?? null)
	}

	/** The edit open is now `open` (null: none): one that closed is dropped or given up, one that opened goes at once. */
	#typingNow(open: number | null) {
		const own = this.#publisher
		if (!own || open === this.#open) return
		const written = this.#written
		const was = this.#open
		this.#open = open
		this.#written = null
		// (A commit still waiting, and another edit already: the others are told it ended, and go by the cell's content.)
		if (this.#committed) this.#drop(this.#committed.draft)
		if (was !== null) {
			if (written && written.id === was) this.#commit(written.draft, open !== null)
			else own.cancel()
		}
		if (open === null) return
		// (Typed here, this pane is the one in use, whatever another pane of the note said last.)
		own.focus()
		own.stepped()
	}

	/**
	 * A text was committed: dropped, or kept in hand until the document has it.
	 * @param now - drop it whether or not the document has it (another edit is open already)
	 */
	#commit(draft: TypingDraft, now: boolean) {
		const until = this.#clocks.sending.now() + committedWaitMs
		this.#committed = { draft, until }
		if (now) this.#drop(draft)
		else this.#lookAgain()
	}

	/** Drops the committed text once the document has it, or `committedWaitMs` passed; else looks again soon. */
	#lookAgain() {
		this.#stopLook = null
		const waiting = this.#committed
		if (!waiting) return
		if (this.#link?.mark?.() || this.#clocks.sending.now() >= waiting.until) return this.#drop(waiting.draft)
		this.#stopLook = this.#clocks.sending.later(() => this.#lookAgain(), committedLookMs)
	}

	/** Tells the others the text was committed, with where the document is if it holds the commit. */
	#drop(draft: TypingDraft) {
		this.#stopLook?.()
		this.#stopLook = null
		this.#committed = null
		this.#publisher?.drop(draft, this.#link?.mark?.() ?? null)
	}

	/** Another version of the spreadsheet is shown: the others' texts are followed into it. */
	#replaced(after: Spreadsheet) {
		const clock = this.#clocks.playing
		this.#previews?.replaced(after, clock.now())
		// (Drawn before the next frame is painted, and after whoever is replacing it is done.)
		queueMicrotask(() => this.#playback?.render())
		this.#stopForget?.()
		this.#stopForget = clock.later(() => this.#previews?.forget(clock.now()), keepVersionMs + 1)
	}

	/** Everyone else as played back now: their texts, set only when they change. */
	#show(previews: TypingPreviews, frames: PeerFrame[]) {
		const link = this.#link
		const typing = previews.show(frames, {
			covers: link?.covers && ((mark) => link.covers!(mark)),
			settle: (peer, seq) => this.#playback?.settle(peer, seq)
		})
		const shown = JSON.stringify(typing)
		if (shown === this.#shown) return
		this.#shown = shown
		this.typing = typing
	}
}
