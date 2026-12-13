<script lang="ts">
	import { functionRow } from './palette-items'
	import type { PaletteState } from './palette-state.svelte'

	/**
	 * The maths palette's popover: a search, then each group, its templates and symbols as tiles of drawn
	 * maths and its functions as rows of their names and what they give. Markup only.
	 */
	interface Props {
		palette: PaletteState
	}

	let { palette }: Props = $props()
	let search: HTMLInputElement | undefined = $state()
	let groups: HTMLElement | undefined = $state()
</script>

<input
	bind:this={search}
	type="search"
	placeholder="Search maths"
	aria-label="Search maths"
	bind:value={palette.query}
	onkeydown={(event) => palette.searchKey(event, groups)}
/>
<div class="oxidian-palette-groups" bind:this={groups} onkeydown={(event) => palette.itemKey(event, search)} role="presentation">
	{#each palette.groups as group (group.name)}
		<div class="oxidian-palette-group-name">{group.name}</div>
		{#if group.layout === 'rows'}
			<div class="oxidian-palette-rows" role="group" aria-label={group.name}>
				{#each group.items as item (item.name)}
					{@const row = functionRow(item)}
					<!-- A press keeps the focus where it was (the maths field being edited). -->
					<button
						type="button"
						class="oxidian-palette-row"
						data-palette-item
						onmousedown={(event) => event.preventDefault()}
						onclick={() => palette.pick(item)}
					>
						<span class="oxidian-palette-row-call"><span class="oxidian-palette-row-name">{item.name}</span><span class="oxidian-palette-row-args">{row?.args ?? ''}</span></span>
						{#if row?.description}<span class="oxidian-palette-row-description">{row.description}</span>{/if}
					</button>
				{/each}
			</div>
		{:else}
			<div class="oxidian-palette-items" role="group" aria-label={group.name}>
				{#each group.items as item (item.name)}
					<!-- The tile's maths isn't read out: its name is (`aria-label`, also its tooltip). -->
					<button
						type="button"
						class="oxidian-palette-item clickable-icon"
						aria-label={item.name}
						data-tooltip-position="top"
						data-palette-item
						onmousedown={(event) => event.preventDefault()}
						onclick={() => palette.pick(item)}
						{@attach (button) => {
							const preview = palette.preview(item)
							preview.setAttribute('aria-hidden', 'true')
							button.replaceChildren(preview)
						}}
					></button>
				{/each}
			</div>
		{/if}
	{:else}
		<div class="oxidian-palette-empty">Nothing found</div>
	{/each}
</div>
