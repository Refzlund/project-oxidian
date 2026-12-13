import type { Thread } from '@oxidian/comments/fold'
import { createSubscriber, SvelteMap } from 'svelte/reactivity'
import type { CommentsContext } from './context.svelte'
import type { AnchorView, CommentHost, Draft } from './host'
import { DRAFT, layout, layoutMode, PIN_SIZE, type LayoutItem, type LayoutMode, type Placed } from './layout'
import type { FileThreads, WriteOutcome } from './store.svelte'
import { isUnread, newestAt } from './when'

/*
	One host's comments, as its pane shows them: which card is open or hovered, the draft of a new thread,
	where every card and pin goes, and the actions the cards call.

	→ The host's anchors are read through `createSubscriber`, so they are re-read on each `'text'` or
	  `'layout'` event while something on screen reads them, and the host is not subscribed otherwise.
	→ Every write goes through `#run`: the one place a refusal or a failed write is shown and reported.
	→ A hovered card or pin never moves under the pointer (`placed` holds it where it was), and no preview
	  opens while a pin is dragged: either would let the pointer leave and re-enter it in a loop.
*/

/** A placed thread with what its card or pin shows. */
export interface ShownThread extends Placed {
	thread: Thread | null
	/** Its anchor, as the host reported it (absent for the draft). */
	anchor?: AnchorView
	unread: boolean
}

/** One pane's comments. */
export class PaneComments {
	readonly host: CommentHost
	readonly ctx: CommentsContext
	/** The leaf id the per-pane toggle is remembered under; null for an embed. */
	readonly paneKey: string | null

	/** The open thread's id, or null. */
	open = $state<string | null>(null)
	/** The hovered thread's id, or null. */
	hover = $state<string | null>(null)
	/** A new thread's spot while its first message is being typed: nothing is written yet. */
	draft = $state.raw<Draft | null>(null)
	/** Why the last action wrote nothing (a refusal, or a failed save), shown in the card until the next one. */
	problem = $state<string | null>(null)
	/** The open card's reply box takes the focus (a card opened by its pin, so typing goes on in it). */
	focusReply = $state(false)
	/** Measured card heights, by thread id (`DRAFT` for a new thread's card). */
	readonly cardHeights = new SvelteMap<string, number>()
	/** A pin being dragged (drawings): which, and how far it has moved (CSS px). Everything placed by it follows. */
	dragging = $state.raw<{ id: string; dx: number; dy: number } | null>(null)

	#tick: () => void
	/** Bumped after the host reveals a thread: its anchors are read anew even if it reported no `'layout'`. */
	#revealed = $state(0)
	/** Where each card or pin was last placed (y): a hovered one is held there. Not reactive (a memo of `placed`). */
	#lastY = new Map<string, number>()

	constructor(host: CommentHost, ctx: CommentsContext, paneKey: string | null) {
		this.host = host
		this.ctx = ctx
		this.paneKey = paneKey
		this.#tick = createSubscriber((update) => host.subscribe(() => update()))
	}

	/** The file's threads (null only between detach and the last render). */
	get file(): FileThreads | null {
		return this.ctx.store.fileFor(this.host.path)
	}

	/** The host's anchors, in reading order. Reactive. */
	get anchors(): readonly AnchorView[] {
		this.#tick()
		void this.#revealed
		return this.host.anchors()
	}

	/** The content layer's width: the free width of a gutter column. Reactive on the host's layout events. */
	get width(): number {
		this.#tick()
		return this.host.contentWidth?.() ?? this.host.layers.content.clientWidth
	}

	/** Why comments can't be written here now, or null. Reactive on the host's events and the build gate. */
	get cannotWrite(): string | null {
		this.#tick()
		return this.host.cannotWrite() ?? this.ctx.gate.reason(this.host.path)
	}

	/** Whether this pane shows comments: the setting, and the per-pane toggle. */
	get shown(): boolean {
		return this.ctx.shownIn(this.paneKey)
	}

	// (Pins never read the width: a drawing or sheet then reads no layout on each pan frame.)
	readonly mode: LayoutMode = $derived.by(() => (this.host.presentation === 'pins' ? 'pins' : layoutMode(this.host.presentation, this.width, this.ctx.ports.phone)))

	/**
	 * The anchors whose thread is drawn: on screen, with lines in the file, and open, unless resolved threads are
	 * shown (or it's the open one, reopened from the panel).
	 */
	readonly drawn: { anchor: AnchorView; thread: Thread }[] = $derived.by(() => {
		const byId = this.file?.byId
		if (!byId) return []
		const showResolved = this.ctx.settings.showResolved
		const seen = new Set<string>()
		const drawn: { anchor: AnchorView; thread: Thread }[] = []
		for (const anchor of this.anchors) {
			const thread = byId.get(anchor.thread)
			if (!thread || anchor.offscreen || seen.has(anchor.thread)) continue
			if (thread.resolved && !showResolved && this.open !== thread.id) continue
			seen.add(anchor.thread)
			drawn.push({ anchor, thread })
		}
		return drawn
	})

	/** Every card or pin, placed. The draft gets a card of its own in a gutter. */
	readonly placed: ShownThread[] = $derived.by(() => {
		const items: LayoutItem[] = this.drawn.map(({ anchor }) => ({ id: anchor.thread, at: anchor.at }))
		const draft = this.draft
		if (draft && this.mode === 'gutter') items.push({ id: DRAFT, at: draft.at })
		const open = draft ? DRAFT : this.open
		const byThread = new Map(this.drawn.map((entry) => [entry.thread.id, entry]))
		const me = this.ctx.me().by
		const hover = this.hover
		const heldY = hover === null ? undefined : this.#lastY.get(hover)
		const drag = this.dragging

		const placed = layout({ mode: this.mode, items, heights: this.cardHeights, open, hold: heldY === undefined ? null : { id: hover!, y: heldY } })
		this.#lastY = new Map(placed.map((p) => [p.id, p.y]))
		return placed.map((placed) => {
			const entry = byThread.get(placed.id)
			const thread = entry?.thread ?? null
			const moved = drag?.id === placed.id ? { x: placed.x + drag.dx, y: placed.y + drag.dy, at: { x: placed.at.x + drag.dx, y: placed.at.y + drag.dy } } : null
			return { ...placed, ...moved, thread, anchor: entry?.anchor, unread: !!thread && isUnread(thread, this.ctx.seen.get(thread.id), me) }
		})
	})

	/** The open thread (null while drafting, or when its lines are gone). */
	get openThread(): Thread | null {
		return this.open === null ? null : (this.file?.byId.get(this.open) ?? null)
	}

	/**
	 * The hovered thread's preview, in pin modes: not for the open one (its card shows), nor while a pin is dragged.
	 * Its `tip` is the pin's, in pane coordinates.
	 */
	get preview(): { thread: Thread; unread: boolean; tip: { x: number; y: number } } | null {
		if (this.mode === 'gutter' || this.hover === null || this.hover === this.open) return null
		const drag = this.dragging
		// (A drag of a pin no longer drawn holds nothing back: its pin went away mid-drag.)
		if (drag && this.placed.some((p) => p.id === drag.id)) return null
		const placed = this.placed.find((p) => p.id === this.hover)
		if (!placed?.thread) return null
		return { thread: placed.thread, unread: placed.unread, tip: this.host.contentToPane({ x: placed.x, y: placed.y + PIN_SIZE }) }
	}

	/** Where a pop-over card points, in pane coordinates: its pin's tip, or the draft's spot. Null in a gutter. */
	get popoverTarget(): { x: number; y: number } | null {
		if (this.mode === 'gutter') return null
		if (this.draft) return this.host.contentToPane(this.draft.at)
		const placed = this.placed.find((p) => p.id === this.open)
		return placed ? this.host.contentToPane({ x: placed.x, y: placed.y + PIN_SIZE }) : null
	}

	/** Opens a thread's card (closing any draft) and marks it seen. */
	openCard = (thread: string): void => {
		this.draft = null
		this.problem = null
		this.focusReply = false
		this.open = thread
		this.markSeen()
		this.host.emphasize?.(thread, 'open')
		void this.ctx.refreshPeople()
		void this.ctx.gate.check(this.host.path)
	}

	/**
	 * A pin pressed: its card opens with the reply box focused (the press leaves the focus on the pin, so what was
	 * typed next went nowhere), or closes when it was open. A finger's tap opens it without the focus: on a phone
	 * that would raise the keyboard over a thread opened only to be read.
	 * @param pointer - what pressed it (`PointerEvent.pointerType`; empty for a key)
	 */
	pinPressed = (thread: string, pointer = 'mouse'): void => {
		if (this.open === thread) return this.close()
		if (pointer === 'touch') this.openCard(thread)
		else this.openToReply(thread)
	}

	/** Opens a thread's card with its reply box focused (a pin pressed, or a block drawn anew after its comment). */
	openToReply = (thread: string): void => {
		this.openCard(thread)
		this.focusReply = true
	}

	/** Opens a new thread's card on a picked spot, its reply box focused. */
	startDraft = (draft: Draft): void => {
		this.open = null
		this.problem = null
		this.draft = draft
		void this.ctx.refreshPeople()
		void this.ctx.gate.check(this.host.path)
	}

	/** Closes the card. An unsent draft leaves nothing behind. */
	close = (): void => {
		this.open = null
		this.draft = null
		this.problem = null
		this.host.emphasize?.(null, 'open')
	}

	/**
	 * Escape pressed anywhere in the pane's window, focus inside the card or not (a card opened from the panel or a
	 * command has none): closes the open card or draft. Not while a menu, a modal or a suggestion list is what
	 * Escape is for.
	 * @returns whether it closed one
	 */
	escape = (target: EventTarget | null): boolean => {
		if (this.open === null && this.draft === null) return false
		if ((target as Element | null)?.closest?.('.modal-container, .menu, .suggestion-container, .prompt')) return false
		this.close()
		return true
	}

	/**
	 * The pointer moved onto `target`: a hover preview ends once the pointer has left the pane (moved to the
	 * panel, a sidebar), even when the anchor it was on never reported leaving.
	 */
	pointerOver = (target: EventTarget | null): void => {
		if (this.hover === null) return
		const pane = this.host.layers.pane.parentElement
		if (pane && target && pane.contains(target as Node)) return
		this.setHover(null)
	}

	setHover = (thread: string | null): void => {
		if (this.hover === thread) return
		this.hover = thread
		this.host.emphasize?.(thread, 'hover')
	}

	/** Marks the open thread seen up to its newest message (called again when new ones arrive while it's open). */
	markSeen = (): void => {
		const thread = this.openThread
		if (thread) this.ctx.markSeen(thread.id, newestAt(thread))
	}

	/** The open threads in reading order, for `<` and `>`. */
	get stepOrder(): string[] {
		const byId = this.file?.byId
		const order: string[] = []
		for (const anchor of this.anchors) {
			const thread = byId?.get(anchor.thread)
			if (thread && !thread.resolved && !order.includes(thread.id)) order.push(thread.id)
		}
		return order
	}

	/**
	 * Opens the next (1) or previous (-1) open thread in reading order, scrolled into view, its card beside it.
	 * One the host can't bring into view (a hidden pin) is skipped.
	 */
	step = async (direction: 1 | -1): Promise<void> => {
		const order = this.stepOrder
		if (!order.length) return
		const from = this.open === null ? -1 : order.indexOf(this.open)
		// (The pointer is on the card's arrow, not on a pin: a hover left over from before would show a preview.)
		this.setHover(null)
		for (let i = 1; i <= order.length; i++) {
			const index = from < 0 ? (direction === 1 ? i - 1 : order.length - i) : (((from + direction * i) % order.length) + order.length) % order.length
			const next = order[index]
			if (next === this.open) return
			if (!(await this.host.reveal(next))) continue
			// Revealing may have scrolled or panned without the host saying so yet: read its anchors again, so the
			// card opens beside the thread's new place, not where the last card was.
			this.#revealed++
			this.openCard(next)
			return
		}
	}

	/** A pin dragged (drawings): how far from its spot it is now. */
	dragPin = (id: string, dx: number, dy: number): void => {
		this.dragging = { id, dx, dy }
	}

	/** The dragged pin dropped: the host moves its thread's spot to where the pin's tip is now. */
	dropPin = (id: string): void => {
		const drag = this.dragging
		const placed = drag?.id === id ? this.placed.find((p) => p.id === id) : undefined
		this.dragging = null
		if (placed) this.host.movePin?.(id, { x: placed.at.x, y: placed.at.y })
	}

	/** A drag given up (the pointer cancelled): the pin goes back to its spot. */
	cancelDrag = (): void => {
		this.dragging = null
	}

	/** Runs one write, showing why it wrote nothing. The UI boundary for write failures. */
	async #run(write: (file: FileThreads) => Promise<WriteOutcome>): Promise<WriteOutcome> {
		const file = this.file
		if (!file) return { ok: false, reason: 'This file is no longer open.' }
		this.problem = null
		try {
			const outcome = await write(file)
			if (!outcome.ok) this.problem = outcome.reason
			return outcome
		} catch (error) {
			// REPORT: the host refused or failed to save; nothing was written, and the card says so.
			console.error(`Oxidian comments: could not write to ${this.host.path}`, error)
			const reason = `Couldn't save: ${error instanceof Error ? error.message : String(error)}`
			this.problem = reason
			return { ok: false, reason }
		}
	}

	/** Sends the reply box's text: the first message of a draft (creating the thread), or a reply. */
	send = async (text: string): Promise<boolean> => {
		const draft = this.draft
		const open = this.open
		if (draft) {
			const outcome = await this.#run((file) => file.start(this.host, draft, text))
			// (The draft's box had the focus: the thread's box keeps it, for a reply at once.)
			if (outcome.ok && outcome.thread) this.openToReply(outcome.thread)
			return outcome.ok
		}
		if (open === null) return false
		const outcome = await this.#run((file) => file.reply(this.host, open, text))
		if (outcome.ok) this.markSeen()
		return outcome.ok
	}

	/** Resolves the open thread and closes its card, as Figma does. */
	resolve = async (): Promise<void> => {
		const open = this.open
		if (open !== null && (await this.#run((file) => file.resolve(this.host, open))).ok) this.close()
	}

	reopen = async (): Promise<void> => {
		const open = this.open
		if (open !== null) await this.#run((file) => file.reopen(this.host, open))
	}

	editMessage = async (message: string, text: string): Promise<boolean> => (await this.#run((file) => file.editOwn(this.host, message, text))).ok

	deleteMessage = async (message: string): Promise<void> => {
		await this.#run((file) => file.deleteOwn(this.host, message))
	}

	/** Deletes the open thread (after the card asked) and closes the card. */
	deleteThread = async (): Promise<void> => {
		const open = this.open
		if (open !== null && (await this.#run((file) => file.deleteThread(this.host, open))).ok) this.close()
	}
}
