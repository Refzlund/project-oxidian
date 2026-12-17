<!--
	@component
	A titled group of settings: a grey heading, a rounded card holding the rows (a thin line between each two),
	and a short note under the card.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'

	interface Props {
		/** The heading above the card; none for a card that needs no name. */
		title?: string
		/** A paragraph at the top of the card, before the rows. */
		intro?: string
		/** A note under the card. */
		footer?: string | null
		children: Snippet
	}

	let { title, intro, footer, children }: Props = $props()
</script>

<section class="group" aria-label={title}>
	{#if title}<h2>{title}</h2>{/if}
	<div class="card">
		{#if intro}<p class="intro">{intro}</p>{/if}
		{@render children()}
	</div>
	{#if footer}<p class="footer">{footer}</p>{/if}
</section>

<style>
	.group {
		margin-top: 22px;
	}
	h2 {
		margin: 0 18px 8px;
		font-size: 14px;
		font-weight: 600;
		color: var(--muted);
	}
	.card {
		border-radius: 26px;
		background: var(--surface);
		overflow: hidden;
	}
	/* A thin line between two rows, inset like the rows' text. */
	.card > :global(* + *) {
		position: relative;
	}
	.card > :global(* + *)::before {
		content: '';
		position: absolute;
		top: 0;
		left: 22px;
		right: 22px;
		border-top: 1px solid color-mix(in srgb, var(--outline) 70%, transparent);
		pointer-events: none;
	}
	.intro {
		margin: 0;
		padding: 16px 22px;
		font-size: 14px;
		color: var(--muted);
	}
	.footer {
		margin: 10px 18px 0;
		font-size: 13px;
		color: var(--muted);
	}
</style>
