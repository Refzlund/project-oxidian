<script lang="ts">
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
	}

	let { x, y, starter, replies, unread, resolved, active, cell = false, onopen, onhover, ondrop }: Props = $props()

	/** How far a press moves before it's a drag rather than a click (CSS px). */
	const dragAfter = 4
	/** The press being followed: where it started, and how far it has moved. */
	let press: { id: number; x: number; y: number } | null = null
	let offset = $state<{ dx: number; dy: number } | null>(null)
	/** The last press was a drag: the click that ends it opens nothing. */
	let dragged = false

	function onPointerDown(event: PointerEvent) {
		event.stopPropagation()
		if (!ondrop || event.button !== 0) return
		press = { id: event.pointerId, x: event.clientX, y: event.clientY }
		dragged = false
		;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
	}

	function onPointerMove(event: PointerEvent) {
		if (!press || event.pointerId !== press.id) return
		const dx = event.clientX - press.x
		const dy = event.clientY - press.y
		if (!offset && Math.hypot(dx, dy) < dragAfter) return
		offset = { dx, dy }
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
	style:left="{x + (offset?.dx ?? 0)}px"
	style:top="{y + (offset?.dy ?? 0)}px"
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
	onpointercancel={() => {
		press = null
		offset = null
	}}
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
