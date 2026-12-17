<!--
	The find bar over the canvas (`canvas-search.ts` finds the matches; the parent keeps which one is current and
	shows it): a field, "3 of 12", previous and next, and close. Enter goes to the next match, Shift+Enter to the
	previous, Escape closes. It takes the focus as it opens, and keeps its keys: the canvas would read a bare
	letter typed here as a tool's shortcut.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'

	interface Props {
		/** How many elements match the query. */
		count: number
		/** Which match is current, from 0; -1 for none. */
		index: number
		/** What's typed; bindable, or read through `onquery`. */
		query?: string
		/** Called with the query on every change to it. */
		onquery?(query: string): void
		/** Goes to the next match (after the last: the parent's choice, the first one usually). */
		next(): void
		/** Goes to the previous match. */
		previous(): void
		/** Closes the bar. */
		close(): void
	}

	let { count, index, query = $bindable(''), onquery, next, previous, close }: Props = $props()

	/** "3 of 12" with a current match, "12 matches" without one, "No matches" for a query that finds nothing. */
	const status = $derived.by(() => {
		if (!query.trim()) return ''
		if (count === 0) return 'No matches'
		if (index < 0) return count === 1 ? '1 match' : `${count} matches`
		return `${index + 1} of ${count}`
	})

	function onInput(e: Event) {
		query = (e.currentTarget as HTMLInputElement).value
		onquery?.(query)
	}

	/** Enter steps through the matches, Escape closes; every key stays in the bar (see the top). */
	function onKeyDown(e: KeyboardEvent) {
		e.stopPropagation()
		// (Enter that ends an input method's composition picks the composed word; it moves nothing.)
		if (e.isComposing) return
		if (e.key === 'Enter') {
			e.preventDefault()
			if (count > 0) (e.shiftKey ? previous : next)()
		} else if (e.key === 'Escape') {
			e.preventDefault()
			close()
		}
	}

	/** Puts an Obsidian icon in a button. */
	const icon = (name: string) => (button: HTMLElement) => setIcon(button, name)

	/** Focuses the field as the bar opens, its text selected so typing replaces a query kept from before. */
	function focusOnOpen(input: HTMLInputElement) {
		input.focus()
		input.select()
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (it only keeps its field's and buttons' keys from the canvas) -->
<div class="oxidian-drawing-find" role="search" aria-label="Find in drawing" onkeydown={onKeyDown}>
	<input
		class="oxidian-drawing-find-input"
		type="text"
		placeholder="Find in drawing"
		aria-label="Find in drawing"
		spellcheck="false"
		value={query}
		oninput={onInput}
		{@attach focusOnOpen}
	/>
	<span class="oxidian-drawing-find-count" aria-live="polite">{status}</span>
	<button class="oxidian-drawing-find-previous clickable-icon" type="button" aria-label="Previous match (Shift+Enter)" disabled={count === 0} onclick={() => previous()} {@attach icon('lucide-chevron-up')}></button>
	<button class="oxidian-drawing-find-next clickable-icon" type="button" aria-label="Next match (Enter)" disabled={count === 0} onclick={() => next()} {@attach icon('lucide-chevron-down')}></button>
	<button class="oxidian-drawing-find-close clickable-icon" type="button" aria-label="Close (Escape)" onclick={() => close()} {@attach icon('lucide-x')}></button>
</div>

<style>
	.oxidian-drawing-find {
		position: absolute;
		top: 8px;
		right: 8px;
		z-index: 3;
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		box-shadow: var(--shadow-s);
		font-size: var(--font-ui-small);
	}

	.oxidian-drawing-find-input {
		width: 180px;
		height: auto;
		font-size: var(--font-ui-small);
	}

	.oxidian-drawing-find-count {
		min-width: 5.5em;
		padding: 0 6px;
		color: var(--text-muted);
		text-align: center;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.oxidian-drawing-find .clickable-icon {
		padding: 4px;
		--icon-size: 16px;
	}

	.oxidian-drawing-find .clickable-icon:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}
</style>
