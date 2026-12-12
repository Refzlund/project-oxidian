<!--
	The PDF view's controls in the editor's top centre, before its zoom: the page field (`3 / 24`, type a page
	number and press Enter), find (Ctrl/Cmd+F), whose bar opens below them, *Back* after a zoom to area, *Show
	originals* when a page has cleared areas, the read-only notice and a failed save's notice. State lives in `controls.svelte.ts`;
	this is markup and wiring only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { PdfControls } from './controls.svelte'

	let { controls }: { controls: PdfControls } = $props()

	let pageInput: HTMLInputElement | null = $state(null)
	let findInput: HTMLInputElement | null = $state(null)
	let editingPage = $state(false)
	/** What the page field shows: the page in view, except while the person types one. */
	let draft = $state('')

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	$effect(() => {
		if (!editingPage) draft = String(controls.page)
	})

	$effect(() => {
		// (Read so the effect runs again on each Ctrl/Cmd+F.)
		void controls.focusFind
		if (!controls.findOpen || !findInput) return
		findInput.focus()
		findInput.select()
	})

	function submitPage() {
		const page = Number.parseInt(draft, 10)
		if (Number.isFinite(page)) controls.actions.goTo(Math.max(1, Math.min(controls.pages, page)))
		editingPage = false
		pageInput?.blur()
	}

	function findKey(e: KeyboardEvent) {
		if (e.key === 'Enter') controls.actions.step(e.shiftKey ? -1 : 1)
		else if (e.key === 'Escape') controls.closeFind()
		else return
		e.preventDefault()
		e.stopPropagation()
	}

	const count = $derived(controls.matches ? `${controls.current + 1} of ${controls.matches}${controls.searching ? '…' : ''}` : controls.query && !controls.searching ? 'No matches' : '')
</script>

<!-- (No label on the wrapper: Obsidian would show it as a tooltip over the gaps; the controls carry theirs.) -->
<div class="oxidian-pdf-controls">
	<label class="oxidian-pdf-page-label">
		<input
			bind:this={pageInput}
			class="oxidian-pdf-page-field"
			type="text"
			inputmode="numeric"
			bind:value={draft}
			size={String(controls.pages).length}
			aria-label={`Page ${controls.page} of ${controls.pages}; type a page number to go there`}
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
		<span class="oxidian-pdf-page-count" aria-hidden="true">/ {controls.pages}</span>
	</label>
	<button type="button" class={['clickable-icon', { 'is-active': controls.findOpen }]} aria-label="Find (Ctrl/Cmd+F)" aria-expanded={controls.findOpen} onclick={() => (controls.findOpen ? controls.closeFind() : controls.openFind())} {@attach icon('lucide-search')}></button>
	{#if controls.canGoBack}
		<button type="button" class="clickable-icon" aria-label="Back to the zoom before (Z)" onclick={() => controls.actions.back()} {@attach icon('lucide-undo-2')}></button>
	{/if}
	{#if controls.hasCovers}
		<button type="button" class={['clickable-icon', { 'is-active': controls.uncovered }]} aria-label="Show originals of cleared areas (hold U)" aria-pressed={controls.uncovered} onclick={() => controls.actions.showOriginals(!controls.uncovered)} {@attach icon('lucide-eye')}></button>
	{/if}
</div>

{#if controls.waiting}
	<p class="oxidian-pdf-waiting" role="status">Waiting for the new version of this PDF. Until it’s here, annotations can’t be changed.</p>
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
