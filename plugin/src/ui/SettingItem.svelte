<script lang="ts">
	import type { Snippet } from 'svelte'

	interface Props {
		name: string
		description?: string
		heading?: boolean
		children?: Snippet
	}

	let { name, description, heading = false, children }: Props = $props()
</script>

<!-- Mirrors Obsidian's own setting markup so it follows the active theme. -->
<div class={['setting-item', { 'setting-item-heading': heading }]}>
	<div class="setting-item-info">
		<div class="setting-item-name">{name}</div>
		{#if description}
			<div class="setting-item-description">{description}</div>
		{/if}
	</div>
	<div class="setting-item-control">
		{@render children?.()}
	</div>
</div>
