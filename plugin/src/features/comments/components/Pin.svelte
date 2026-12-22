<script lang="ts">
	import { keepToRay, type Ray } from '../../../shared/axis-lock'
	import type { AuthorLook } from '../authors'

	/**
	 * A thread's pin: a circle with its bottom-left corner pointed at the spot, the starter's initial in their
	 * colour, the reply count beside it, and a dot for news. Placed by its top-left in its layer.
	 */
	interface Props {
		x: number
		y: number
		starter: AuthorLook
		/** Messages after the first. */
		replies: number
		unread: boolean
		/** A resolved thread shown because "Show resolved comments" is on. */
		resolved: boolean
		/** Its card is open. */
		active: boolean
		/** A whole-cell sheet comment: a corner triangle instead of a pin. */
		cell?: boolean
		/** Pressed, by what (`PointerEvent.pointerType`: `mouse`, `pen`, `touch`; empty for a key). */
		onopen: (pointer: string) => void
		onhover: (inside: boolean) => void
		/**
		 * The pin can be dragged (drawings): called when it's dropped, with how far it moved (CSS px). A press
		 * that moves less than a few pixels is a click.
		 */
		ondrop?: (dx: number, dy: number) => void
		/**
		 * The pin is being dragged, this far from where the press began: whoever places it moves it (with the
		 * card and preview placed by it). Without it, the pin moves itself until dropped.
		 */
		ondragmove?: (dx: number, dy: number) => void
		/** A drag given up (the pointer cancelled, or the press found lost): the pin goes back. */
		ondragcancel?: () => void
	}

	let { x, y, starter, replies, unread, resolved, active, cell = false, onopen, onhover, ondrop, ondragmove, ondragcancel }: Props = $props()

	/** How far a press moves before it's a drag rather than a click (CSS px). */
	const dragAfter = 4
	/** The press being followed: where it started, and how far it has moved. */
	let press: { id: number; x: number; y: number; ray: Ray | null } | null = null
	let offset = $state<{ dx: number; dy: number } | null>(null)
	/** The last press was a drag: the click that ends it opens nothing. */
	let dragged = false

	function onPointerDown(event: PointerEvent) {
		event.stopPropagation()
		if (!ondrop || event.button !== 0) return
		press = { id: event.pointerId, x: event.clientX, y: event.clientY, ray: null }
		dragged = false
		;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
	}

	/** Ends the press without a drop: the pin goes back. */
	function giveUp() {
		const wasDragging = !!offset
		press = null
		offset = null
		if (wasDragging) ondragcancel?.()
	}

	// Taken away mid-drag (comments hidden, or its thread deleted elsewhere): no pointerup will come, so the drag
	// is given up here, or the pane would keep placing a pin that's gone and hold back every preview.
	$effect(() => giveUp)

	function onPointerMove(event: PointerEvent) {
		if (!press || event.pointerId !== press.id) return
		// No button held: the press ended where this pin never heard it (its pointerup lost). A hover is never a
		// drag, or the pin would run from the pointer on every move over it.
		if (event.buttons === 0) return giveUp()
		if (!offset && Math.hypot(event.clientX - press.x, event.clientY - press.y) < dragAfter) return
		// (Shift keeps it to a line out of where it was, as what's drawn: `shared/axis-lock.ts`.)
		const { at, ray } = keepToRay(press, { x: event.clientX, y: event.clientY }, event.shiftKey, press.ray, 1)
		press.ray = ray
		const dx = at.x - press.x
		const dy = at.y - press.y
		offset = { dx, dy }
		ondragmove?.(dx, dy)
	}

	function onPointerUp(event: PointerEvent) {
		if (!press || event.pointerId !== press.id) return
		press = null
		const moved = offset
		offset = null
		if (!moved) return
		dragged = true
		ondrop?.(moved.dx, moved.dy)
	}

	const initial = $derived(Array.from(starter.name.trim())[0]?.toLocaleUpperCase() ?? '?')
	const label = $derived(`Comment by ${starter.name}${replies ? `, ${replies} ${replies === 1 ? 'reply' : 'replies'}` : ''}${unread ? ', unread' : ''}${resolved ? ', resolved' : ''}`)
</script>

<button
	class={['oxidian-comments-pin', { 'is-active': active, 'is-resolved': resolved, 'is-cell': cell, 'has-replies': replies > 0, 'is-dragging': !!offset }]}
	style:left="{x + (ondragmove ? 0 : (offset?.dx ?? 0))}px"
	style:top="{y + (ondragmove ? 0 : (offset?.dy ?? 0))}px"
	style:--oxidian-comments-author={starter.color}
	aria-label={label}
	aria-expanded={active}
	onclick={(event) => {
		event.stopPropagation()
		if (dragged) {
			dragged = false
			return
		}
		onopen((event as MouseEvent & { pointerType?: string }).pointerType ?? '')
	}}
	onpointerdown={onPointerDown}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={giveUp}
	onpointerenter={() => onhover(true)}
	onpointerleave={() => onhover(false)}
	onfocus={() => onhover(true)}
	onblur={() => onhover(false)}
>
	{#if !cell}
		<span class="oxidian-comments-pin-initial">{initial}</span>
		{#if replies > 0}<span class="oxidian-comments-pin-count">{replies}</span>{/if}
	{/if}
	{#if unread}<span class="oxidian-comments-unread" aria-hidden="true"></span>{/if}
</button>
