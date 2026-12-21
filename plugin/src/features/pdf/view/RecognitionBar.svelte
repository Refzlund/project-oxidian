<!--
	The bar at the top of the pages that offers to recognise a PDF's text, shows how far it is, and says when it
	stopped on a problem (`recognition.svelte.ts` decides when). Markup and wiring only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { Recognition } from './recognition.svelte'

	let { recognition }: { recognition: Recognition } = $props()

	const bar = $derived(recognition.bar)

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	/** What the offer opens with, by what the person was after. */
	const offers = {
		select: 'This page has no text to select: its letters are',
		find: 'This PDF has no text to search: its letters are',
		'find-some': 'Some pages of this PDF weren’t searched, as they have no text: their letters are'
	}

	/** Button presses' work is reported by `recognition` itself; nothing waits for it here. */
	const start = () => void recognition.start()
	const stop = () => void recognition.stop()
</script>

{#if bar}
	<div class="oxidian-pdf-recognition" role="status">
		{#if bar.kind === 'offer'}
			<span class="oxidian-pdf-recognition-text">
				{offers[bar.why]} drawn as shapes or a picture. Oxidian can recognise them, on this device.{bar.size ? ` The first time, it downloads ${bar.size}.` : ''}
			</span>
			<button type="button" class="mod-cta" onclick={start}>Recognise text</button>
			<button type="button" class="clickable-icon" aria-label="Not now" onclick={() => recognition.dismiss()} {@attach icon('lucide-x')}></button>
		{:else if bar.kind === 'reading'}
			<span class="oxidian-pdf-recognition-text">Recognising text. {bar.stage}…</span>
			{#if bar.pages > 1}
				<progress max={bar.pages} value={bar.done} aria-label={`${bar.done} of ${bar.pages} pages`}></progress>
				<span class="oxidian-pdf-recognition-count">{bar.done} of {bar.pages}</span>
			{/if}
			<button type="button" onclick={stop}>Stop</button>
		{:else}
			<span class="oxidian-pdf-recognition-text">Text recognition stopped: {bar.problem}</span>
			<button type="button" onclick={start}>Try again</button>
			<button type="button" class="clickable-icon" aria-label="Close" onclick={() => recognition.dismiss()} {@attach icon('lucide-x')}></button>
		{/if}
	</div>
{/if}
