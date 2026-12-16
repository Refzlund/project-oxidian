<!--
	A formula field: a textarea over a copy of its text in which references are coloured (a textarea
	can't colour its own text). The cell editor and the formula bar both use it; whichever the session
	says has the typing takes the focus. Draws and passes events on only.
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import { colorSegments } from './formula-editing'
	import type { SheetSession } from './session.svelte'

	let {
		session,
		place,
		label,
		onkeydown,
		onbeforeinput
	}: {
		session: SheetSession
		place: 'cell' | 'bar'
		label: string
		onkeydown: (e: KeyboardEvent) => void
		/** Text about to be typed (brace pairing, `grid-input.ts`). */
		onbeforeinput: (e: InputEvent) => void
	} = $props()

	let textarea: HTMLTextAreaElement | undefined = $state()
	const editing = $derived(session.editing)
	const mine = $derived(editing?.place === place)
	const text = $derived.by(() => {
		if (editing) return editing.text
		void session.version
		const { row, col } = session.selection.active
		return session.inputText(row, col)
	})
	const segments = $derived(colorSegments(text))

	// Text and caret changed from elsewhere (a picked cell, a chosen function, the other field): into the textarea.
	$effect(() => {
		const value = text
		const caret = editing?.caret
		const caretEnd = editing?.caretEnd ?? caret
		const own = mine
		const el = textarea
		if (!el) return
		untrack(() => {
			if (el.value !== value) el.value = value
			if (own && caret !== undefined && caretEnd !== undefined && (el.selectionStart !== caret || el.selectionEnd !== caretEnd)) el.setSelectionRange(caret, caretEnd)
		})
	})

	// The field where typing goes has the focus.
	$effect(() => {
		const el = textarea
		if (mine && el && el.ownerDocument.activeElement !== el) untrack(() => el.focus({ preventScroll: true }))
	})

	/** The textarea's text and caret into the session. */
	function sync() {
		if (!textarea || !session.editing) return
		session.updateEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd)
	}

	function onfocus() {
		if (!textarea) return
		if (!session.editing) session.startEdit({ place, caret: textarea.selectionStart })
		else session.editIn(place)
	}

	// Leaving the sheet altogether (not just moving between the cell and the formula bar) finishes typing.
	// → GOTCHA: only while the textarea is still on the page. Chrome (Obsidian's) also sends a blur to a
	//   focused element as it is taken off the page, as this one is when the edit goes on in a maths field
	//   (`MathCellEditor.svelte`). The focus is then nowhere until the field takes it: at once with the maths
	//   runtime's fields (`focusAtOnce`), 60 ms later with MathLive's own `focus()` (0.111.4, `onFocus`), which
	//   is what this was found with. Read as leaving the sheet, that committed the edit as
	//   the cell opened, and the field flickered.
	function onblur() {
		const left = textarea
		setTimeout(() => {
			if (!left?.isConnected) return
			if (session.editing && !session.hasFocus()) session.commitEdit(null)
		}, 0)
	}
</script>

<div class={['oxidian-sheet-input-box', `is-${place}`]}>
	<div class="oxidian-sheet-mirror" aria-hidden="true">
		{#each segments as segment, i (i)}
			{#if segment.color}
				<span class="oxidian-sheet-ref-text" style:color={`var(--color-${segment.color})`}>{segment.text}</span>
			{:else}
				{segment.text}
			{/if}
		{/each}&#8203;
	</div>
	<textarea
		bind:this={textarea}
		class="oxidian-sheet-input"
		aria-label={label}
		rows="1"
		spellcheck="false"
		autocomplete="off"
		autocapitalize="off"
		enterkeyhint="done"
		readonly={session.readOnly}
		oninput={sync}
		onkeyup={sync}
		onpointerup={sync}
		{onkeydown}
		{onbeforeinput}
		{onfocus}
		{onblur}
	></textarea>
</div>
