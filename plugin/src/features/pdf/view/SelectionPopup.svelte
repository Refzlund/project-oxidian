<!--
	The pop-up over text selected on the pages, or over text marks (clicked, or just made from it; design → Text
	highlights): the colours (1–6 pick the first six), the four styles (each lit one with its marks' colour
	under it, so a yellow highlight and a red underline show at once), the items features add (copy quote, copy
	link, search vault, …) and, for marks, delete. Over a cleared area or a redaction mark clicked, what it is and
	delete. State lives in `selection-popup.svelte.ts`; this is markup and wiring only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import { strokeCss } from '../../../shared/colors'
	import type { TextMarkStyle } from '../core/types'
	import { keyedColours } from './highlight-colours'
	import { placePopup } from './popup-place'
	import type { SelectionPopupState } from './selection-popup.svelte'

	let { popup }: { popup: SelectionPopupState } = $props()

	let width = $state(0)
	let height = $state(0)
	let colourInput: HTMLInputElement | null = $state(null)
	/** The hidden heading naming the toolbar (several PDF views can be open). */
	const titleId = `oxidian-pdf-popup-${Math.random().toString(36).slice(2, 8)}`

	const place = $derived(popup.anchor ? placePopup(popup.anchor, { w: width, h: height }, popup.bounds) : null)
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
	const styles: [TextMarkStyle, string, string][] = [
		['highlight', 'lucide-highlighter', 'Highlight'],
		['underline', 'lucide-underline', 'Underline'],
		['strike', 'lucide-strikethrough', 'Strikethrough'],
		['squiggly', 'lucide-spline', 'Squiggle']
	]

	/** A colour's name for screen readers and tooltips, with its key. */
	function colourLabel(colour: string, i: number): string {
		const name = colour.startsWith('#') ? colour : colour[0].toUpperCase() + colour.slice(1)
		return i < keyedColours.length ? `${name} (${i + 1})` : name
	}

	/** Keeps the text selected: a press in the pop-up neither moves the focus nor clears the selection. */
	const keep = (e: Event) => e.preventDefault()

	/** What the pop-up is over, for its title. */
	const title = $derived(popup.area ? (popup.area.type === 'cover' ? 'Cleared area' : 'Marked for redaction') : popup.focus.length ? 'Highlight' : 'Selected text')

	/** A lit style's label: its marks' colour said too, as the bar under it shows it. */
	function styleLabel(label: string, colour: string | null | undefined): string {
		return colour ? `${label} (${colour.startsWith('#') ? colour : colour[0].toUpperCase() + colour.slice(1)})` : label
	}
</script>

{#if (popup.selection || popup.area) && popup.anchor}
	<!-- (Labelled by a hidden heading, not `aria-label`: Obsidian would show that as a tooltip over the gaps.) -->
	<div
		class={['oxidian-pdf-popup', { 'is-below': place?.below }]}
		role="toolbar"
		tabindex="-1"
		aria-labelledby={titleId}
		bind:clientWidth={width}
		bind:clientHeight={height}
		style:left={`${place?.x ?? 0}px`}
		style:top={`${place?.y ?? 0}px`}
		onpointerdown={keep}
		onmousedown={keep}
	>
		<span id={titleId} class="oxidian-pdf-popup-title">{title}</span>
		{#if popup.area}
			<div class="oxidian-pdf-popup-row">
				<span class="oxidian-pdf-popup-label" aria-hidden="true">{title}</span>
				<span class="oxidian-pdf-popup-divider" aria-hidden="true"></span>
				<button
					type="button"
					class="clickable-icon"
					aria-label={popup.area.type === 'cover' ? 'Delete, bringing the original back (Delete)' : 'Unmark (Delete)'}
					onclick={() => popup.actions.remove()}
					{@attach icon('lucide-trash-2')}
				></button>
			</div>
		{:else if popup.selection}
			<div class="oxidian-pdf-popup-row">
				{#each popup.colours as colour, i (colour)}
					<button
						type="button"
						class={['oxidian-pdf-swatch', { 'is-active': popup.colour === colour }]}
						style:--oxidian-pdf-swatch={strokeCss(colour)}
						aria-label={colourLabel(colour, i)}
						aria-pressed={popup.colour === colour}
						onclick={() => popup.actions.pickColour(colour)}
					></button>
				{/each}
				<button type="button" class="clickable-icon" aria-label="Another colour" onclick={() => colourInput?.click()} {@attach icon('lucide-plus')}></button>
				<input bind:this={colourInput} type="color" class="oxidian-pdf-colour-input" tabindex="-1" aria-hidden="true" onchange={(e) => popup.actions.pickColour(e.currentTarget.value)} />
			</div>
			<div class="oxidian-pdf-popup-row">
				{#each styles as [style, iconName, label] (style)}
					{@const lit = style in popup.styles}
					{@const colour = popup.styles[style]}
					<button
						type="button"
						class={['clickable-icon', 'oxidian-pdf-style', { 'is-active': lit, 'has-colour': !!colour }]}
						style:--oxidian-pdf-swatch={colour ? strokeCss(colour) : null}
						aria-label={styleLabel(label, colour)}
						aria-pressed={lit}
						onclick={() => popup.actions.pickStyle(style)}
						{@attach icon(iconName)}
					></button>
				{/each}
				{#if popup.items.length || popup.focus.length}
					<span class="oxidian-pdf-popup-divider" aria-hidden="true"></span>
				{/if}
				{#each popup.items as item (item.id)}
					<button type="button" class="clickable-icon" aria-label={item.label} onclick={() => popup.actions.run(item)} {@attach icon(item.icon)}></button>
				{/each}
				{#if popup.focus.length}
					<button type="button" class="clickable-icon" aria-label="Delete highlight (Delete)" onclick={() => popup.actions.remove()} {@attach icon('lucide-trash-2')}></button>
				{/if}
			</div>
		{/if}
	</div>
{/if}
