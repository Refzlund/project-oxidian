<script lang="ts">
	import type { PaletteState } from './palette-state.svelte'

	/** The maths palette's popover: a search, then each group's templates and symbols. Markup only. */
	interface Props {
		palette: PaletteState
	}

	let { palette }: Props = $props()
</script>

<input
	type="search"
	placeholder="Search maths"
	aria-label="Search maths"
	bind:value={palette.query}
	onkeydown={(event) => {
		if (event.key !== 'Enter' || !palette.first) return
		event.preventDefault()
		palette.pick(palette.first)
	}}
/>
<div class="oxidian-palette-groups">
	{#each palette.groups as group (group.name)}
		<div class="oxidian-palette-group-name">{group.name}</div>
		<div class="oxidian-palette-items">
			{#each group.items as item (item.name)}
				<!-- A press keeps the focus where it was (the maths field being edited). -->
				<button
					type="button"
					class="oxidian-palette-item clickable-icon"
					aria-label={item.name}
					data-tooltip-position="top"
					onmousedown={(event) => event.preventDefault()}
					onclick={() => palette.pick(item)}
					{@attach (button) => {
						button.replaceChildren(palette.preview(item))
					}}
				></button>
			{/each}
		</div>
	{:else}
		<div class="oxidian-palette-empty">Nothing found</div>
	{/each}
</div>
