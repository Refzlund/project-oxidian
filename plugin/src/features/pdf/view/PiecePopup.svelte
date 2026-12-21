<!--
	The pop-up by a moved part of a page while it's selected (`pieces.ts`): whether its original shows too, and delete.
	In the manner of the cleared areas' (`SelectionPopup.svelte`), whose look it has. Markup and wiring only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { PiecePopupState } from './piece-popup.svelte'
	import { placePopup } from './popup-place'

	let { popup }: { popup: PiecePopupState } = $props()

	let width = $state(0)
	let height = $state(0)
	/** The hidden heading naming the toolbar (several PDF views can be open). */
	const titleId = `oxidian-pdf-piece-popup-${Math.random().toString(36).slice(2, 8)}`

	const place = $derived(popup.anchor ? placePopup(popup.anchor, { w: width, h: height }, popup.bounds) : null)
	const title = $derived(popup.count > 1 ? `${popup.count} moved parts` : 'Moved part')
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
	/** Keeps the piece selected and the focus where it is. */
	const keep = (e: Event) => e.preventDefault()
</script>

{#if popup.anchor}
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
		<div class="oxidian-pdf-popup-row">
			<span class="oxidian-pdf-popup-label" aria-hidden="true">{title}</span>
			<span class="oxidian-pdf-popup-divider" aria-hidden="true"></span>
			<button type="button" class={['oxidian-pdf-popup-toggle', { 'is-active': popup.original }]} aria-pressed={popup.original} onclick={() => popup.actions.showOriginal(!popup.original)}>
				<span class="oxidian-pdf-popup-toggle-icon" {@attach icon(popup.original ? 'lucide-eye' : 'lucide-eye-off')}></span>
				Show the original too
			</button>
			<button type="button" class="clickable-icon" aria-label="Delete, bringing the original back (Delete)" onclick={() => popup.actions.remove()} {@attach icon('lucide-trash-2')}></button>
		</div>
	</div>
{/if}
