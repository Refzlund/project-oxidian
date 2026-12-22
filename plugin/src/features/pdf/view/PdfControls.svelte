<!--
	The PDF view's controls in the editor's top left, under undo and redo and above its zoom
	(`controls-place.ts`): the page field (`3 / 24`, type a page
	number and press Enter), find (Ctrl/Cmd+F), whose bar opens below them, *Back* after a zoom to area, *Show
	originals* when a page has cleared areas, the read-only notice and a failed save's notice. On a phone, the zoom while
	it changes, as a pinch has no label (the zoom group is hidden there; styles.css puts these in the top row's middle). State lives in `controls.svelte.ts`;
	this is markup and wiring only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import { labelOf, pageForLabel } from '../own/labels'
	import type { PdfControls } from './controls.svelte'

	let { controls }: { controls: PdfControls } = $props()

	/** The page field, to leave it once a page was typed. */
	let pageInput: HTMLInputElement | null = $state(null)
	/** Find's field, focused each time find opens. */
	let findInput: HTMLInputElement | null = $state(null)
	/** The person is typing a page: the field stops following the page in view. */
	let editingPage = $state(false)
	/** What the page field shows: the page in view, except while the person types one. */
	let draft = $state('')

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	$effect(() => {
		if (!editingPage) draft = labelOf(controls.labels, controls.page)
	})

	/** The page field's width in characters (its `size`, and `--oxidian-page-chars` for a phone's): the longest page number or label (labels kept to a few). */
	const fieldSize = $derived(Math.min(8, Math.max(String(controls.pages).length, ...(controls.labels ?? []).map((label) => label.length))))

	$effect(() => {
		// (Read so the effect runs again on each Ctrl/Cmd+F.)
		void controls.focusFind
		if (!controls.findOpen || !findInput) return
		findInput.focus()
		findInput.select()
	})

	/**
	 * Goes to the page typed in the page field (a label first, `iv`; else a page number, one past the end going to
	 * the last page), then leaves the field. Nothing it can read leaves the view where it is.
	 */
	function submitPage() {
		// A label first (`iv`), else a page number, a number past the end going to the last page.
		const number = Number.parseInt(draft, 10)
		const page = pageForLabel(controls.labels, draft, controls.pages) ?? (Number.isFinite(number) ? Math.max(1, Math.min(controls.pages, number)) : null)
		if (page !== null) controls.actions.goTo(page)
		editingPage = false
		pageInput?.blur()
	}

	/** Find's keys: Enter the next match, Shift+Enter the one before, Escape closes find. Others are typed. */
	function findKey(e: KeyboardEvent) {
		if (e.key === 'Enter') controls.actions.step(e.shiftKey ? -1 : 1)
		else if (e.key === 'Escape') controls.closeFind()
		else return
		e.preventDefault()
		e.stopPropagation()
	}

	/** What find says of its matches: `3 of 12`, `…` while still reading pages, or *No matches*. */
	const count = $derived(controls.matches ? `${controls.current + 1} of ${controls.matches}${controls.searching ? '…' : ''}` : controls.query && !controls.searching ? 'No matches' : '')
</script>

<!-- (No label on the wrapper: Obsidian would show it as a tooltip over the gaps; the controls carry theirs.) -->
<div class="oxidian-pdf-controls">
	<label class="oxidian-pdf-page-label">
		<input
			bind:this={pageInput}
			class="oxidian-pdf-page-field"
			type="text"
			inputmode={controls.labels ? 'text' : 'numeric'}
			bind:value={draft}
			size={fieldSize}
			style:--oxidian-page-chars={fieldSize}
			aria-label={`Page ${labelOf(controls.labels, controls.page)} (${controls.page} of ${controls.pages}); type a page number or label to go there`}
			onfocus={(e) => {
				editingPage = true
				e.currentTarget.select()
			}}
			onblur={() => (editingPage = false)}
			onkeydown={(e) => {
				if (e.key === 'Enter') submitPage()
				else if (e.key === 'Escape') {
					editingPage = false
					pageInput?.blur()
				} else return
				e.preventDefault()
				e.stopPropagation()
			}}
		/>
		<!-- With labels, the page's place is said too: page iv is the 4th of 120. -->
		<span class="oxidian-pdf-page-count" aria-hidden="true">{controls.labels ? `(${controls.page} / ${controls.pages})` : `/ ${controls.pages}`}</span>
	</label>
	<button type="button" class={['clickable-icon', { 'is-active': controls.findOpen }]} aria-label="Find (Ctrl/Cmd+F)" aria-expanded={controls.findOpen} onclick={() => (controls.findOpen ? controls.closeFind() : controls.openFind())} {@attach icon('lucide-search')}></button>
	{#if controls.canGoBack}
		<button type="button" class="clickable-icon" aria-label="Back to the zoom before (Z)" onclick={() => controls.actions.back()} {@attach icon('lucide-undo-2')}></button>
	{/if}
	{#if controls.hasCovers}
		<button type="button" class={['clickable-icon', { 'is-active': controls.uncovered }]} aria-label="Show originals of cleared areas and moved parts (hold U)" aria-pressed={controls.uncovered} onclick={() => controls.actions.showOriginals(!controls.uncovered)} {@attach icon('lucide-eye')}></button>
	{/if}
</div>

<!-- A phone's zoom while it changes (styles.css shows it on phones only): pinch zooms there, with no label. -->
<span class={['oxidian-pdf-zoom-flash', { 'is-shown': controls.zoomChanging }]} aria-hidden="true">{Math.round(controls.zoom * 100)}%</span>

{#if controls.readOnly}
	<p class="oxidian-pdf-waiting" role="status">
		{controls.readOnly.text}
		{#if controls.readOnly.retry}
			<button type="button" onclick={() => controls.retryNotes()}>Try again</button>
		{/if}
	</p>
{/if}

{#if controls.saveError}
	<p class="oxidian-pdf-waiting oxidian-pdf-save-error" role="alert">Couldn’t save annotations: {controls.saveError}. Retrying…</p>
{/if}

{#if controls.findOpen}
	<div class="oxidian-pdf-find" role="search">
		<input
			bind:this={findInput}
			class="oxidian-pdf-find-field"
			type="search"
			placeholder="Find in PDF"
			aria-label="Find in PDF"
			value={controls.query}
			oninput={(e) => controls.actions.search(e.currentTarget.value)}
			onkeydown={findKey}
		/>
		<span class="oxidian-pdf-find-count" role="status">{count}</span>
		<button type="button" class="clickable-icon" aria-label="Previous match (Shift+Enter)" disabled={!controls.matches} onclick={() => controls.actions.step(-1)} {@attach icon('lucide-chevron-up')}></button>
		<button type="button" class="clickable-icon" aria-label="Next match (Enter)" disabled={!controls.matches} onclick={() => controls.actions.step(1)} {@attach icon('lucide-chevron-down')}></button>
		<button type="button" class="clickable-icon" aria-label="Close find (Escape)" onclick={() => controls.closeFind()} {@attach icon('lucide-x')}></button>
	</div>
{/if}
