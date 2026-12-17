<!--
	@component
	A Settings sub-page's frame, One UI style: a back button, the page's big title, then its groups.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import { goto } from '$app/navigation'
	import IconButton from '#lib/components/IconButton.svelte'

	interface Props {
		title: string
		children: Snippet
		/** Where Back goes; by default the previous screen, or Settings when there is none. */
		onback?: () => void
	}

	let { title, children, onback }: Props = $props()

	const back = () => (onback ? onback() : history.length > 1 ? history.back() : void goto('/settings'))
</script>

<div class="top">
	<IconButton icon="back" label="Back" onclick={back} />
</div>
<main class="page">
	<h1>{title}</h1>
	{@render children()}
</main>

<style>
	.top {
		padding: calc(var(--safe-top) + 4px) 4px 0;
	}
	.page {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 12px calc(32px + var(--safe-bottom));
	}
	h1 {
		margin: 24px 14px 8px;
		font-size: 30px;
		font-weight: 700;
		line-height: 1.25;
	}
</style>
