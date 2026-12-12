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
		onopen: () => void
		onhover: (inside: boolean) => void
	}

	let { x, y, starter, replies, unread, resolved, active, cell = false, onopen, onhover }: Props = $props()

	const initial = $derived(Array.from(starter.name.trim())[0]?.toLocaleUpperCase() ?? '?')
	const label = $derived(`Comment by ${starter.name}${replies ? `, ${replies} ${replies === 1 ? 'reply' : 'replies'}` : ''}${unread ? ', unread' : ''}${resolved ? ', resolved' : ''}`)
</script>

<button
	class={['oxidian-comments-pin', { 'is-active': active, 'is-resolved': resolved, 'is-cell': cell, 'has-replies': replies > 0 }]}
	style:left="{x}px"
	style:top="{y}px"
	style:--oxidian-comments-author={starter.color}
	aria-label={label}
	aria-expanded={active}
	onclick={(event) => {
		event.stopPropagation()
		onopen()
	}}
	onpointerdown={(event) => event.stopPropagation()}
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
