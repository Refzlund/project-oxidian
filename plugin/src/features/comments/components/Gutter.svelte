<script lang="ts">
	import { DRAFT } from '../layout'
	import type { PaneComments } from '../pane.svelte'
	import { measure } from './measure'
	import PinLayer from './PinLayer.svelte'
	import PreviewCard from './PreviewCard.svelte'
	import ThreadCard from './ThreadCard.svelte'

	/**
	 * The gutter beside a note's text (Live Preview, Reading view, a PDF): mounted in the host's content layer, which
	 * the host puts where the column goes. Cards stack with a leader line back to their text; in a narrow pane, pins
	 * stack in the margin and the card opens as a pop-over (`Popover`).
	 */
	interface Props {
		pane: PaneComments
	}

	let { pane }: Props = $props()

	const ctx = $derived(pane.ctx)
	/** Where a leader line meets the column: its left edge, or its right edge when the gutter is on the left. */
	const left = $derived(ctx.settings.side === 'left')
	const cardWidth = $derived(Math.min(300, Math.max(0, pane.width - 8)))
</script>

{#if pane.shown}
	<div class={['oxidian-comments-gutter-cards', `is-${pane.mode}`, { 'is-left': left }]} style:--oxidian-comments-card-width="{cardWidth}px">
		{#if pane.mode === 'gutter'}
			<svg class="oxidian-comments-leaders" aria-hidden="true">
				{#each pane.placed as placed (placed.id)}
					{@const emphasised = placed.id === pane.open || placed.id === pane.hover || placed.id === DRAFT}
					{#if emphasised || Math.abs(placed.y - placed.at.y) > 1}
						{@const edge = left ? cardWidth : 0}
						{@const reach = left ? cardWidth + 16 : -16}
						<polyline class={{ 'is-emphasised': emphasised }} points="{edge},{placed.y + 14} {reach},{placed.at.y + 10}" />
					{/if}
				{/each}
			</svg>
			{#each pane.placed as placed (placed.id)}
				<div class="oxidian-comments-slot" style:top="{placed.y}px" {@attach measure(({ h }) => pane.cardHeights.set(placed.id, h))}>
					{#if placed.id === DRAFT}
						<ThreadCard {pane} thread={null} />
					{:else if placed.thread && placed.id === pane.open}
						<ThreadCard {pane} thread={placed.thread} />
					{:else if placed.thread}
						<PreviewCard
							thread={placed.thread}
							{ctx}
							unread={placed.unread}
							onopen={() => pane.openCard(placed.id)}
							onhover={(inside) => pane.setHover(inside ? placed.id : null)}
						/>
					{/if}
				</div>
			{/each}
		{:else}
			<PinLayer {pane} />
		{/if}
	</div>
{/if}
