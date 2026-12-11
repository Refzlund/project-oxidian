<script lang="ts" module>
	/** What Obsidian can call on a rendered property editor. */
	export interface LocationEditorHandle {
		setValue(value: unknown): void
		focus(mode?: 'both' | 'start' | 'end'): void
	}
</script>

<script lang="ts">
	import { setIcon, type App } from 'obsidian'
	import { untrack } from 'svelte'
	import { displayAddress } from './geo'
	import {
		closeLink,
		linkLabel,
		linkQuery,
		locationText,
		parseNoteLink,
		type NoteLocationSuggestion
	} from './note-locations'
	import { PlaceSuggest } from './place-suggest'
	import type { PlaceSearch, PlaceSuggestion } from './search'

	interface Props {
		app: App
		value: unknown
		places: PlaceSearch
		/** Saves a typed address. */
		onchange: (address: string | null) => void
		/** Saves a picked place; resolves to the address saved, or null if nothing was. */
		onpick: (suggestion: PlaceSuggestion) => Promise<string | null>
		/** The notes with a location whose name or alias contains the text typed after `[[`. */
		notes: (query: string) => NoteLocationSuggestion[]
		/** Saves a link to a picked note; resolves to the text saved, or null if nothing was. */
		onpicknote: (suggestion: NoteLocationSuggestion) => Promise<string | null>
		/** Where a `[[link]]` leads: the note's name and its address, or null when not to a note with a location. */
		linked: (link: string) => { note: string; address: string } | null
		/** Calls back whenever any note's properties change (a linked note's address may have); returns a stop function. */
		onnoteschanged: (callback: () => void) => () => void
		/** Opens the address (or the linked note's address) in Google Maps. */
		open: (address: string) => void
		/** Opens the note a `[[link]]` points to (in a new tab with Ctrl/Cmd or the middle button). */
		opennote: (link: string, event: MouseEvent) => void
		/** Hands focus back to Obsidian's Properties panel / Bases cell, like its own Text type. */
		onblur: () => void
		/** Filled in by this component so Obsidian can update or focus it. */
		handle: Partial<LocationEditorHandle>
	}

	let {
		app,
		value,
		places,
		onchange,
		onpick,
		notes,
		onpicknote,
		linked,
		onnoteschanged,
		open,
		opennote,
		onblur,
		handle
	}: Props = $props()

	/** Bumped when notes change, so a linked note's new address shows. */
	let notesVersion = $state(0)
	$effect(() => onnoteschanged(() => notesVersion++))

	const asText = (v: unknown) => locationText(v) ?? ''

	let text = $state(untrack(() => asText(value)))
	let saved = untrack(() => asText(value))
	const link = $derived(parseNoteLink(text))
	/** The note a link leads to, and its address. */
	const target = $derived.by(() => {
		void notesVersion
		return link ? linked(text) : null
	})
	/** A link that doesn't lead to a note with a location. */
	const brokenLink = $derived(!!link && !target)
	/**
	 * What the field shows while it isn't being edited: the address short, also for a link (the linked
	 * note's address); a link that leads nowhere shows its name.
	 */
	const shown = $derived(target ? displayAddress(target.address) : link ? linkLabel(link) : displayAddress(text))
	/** Why the last search failed (e.g. a wrong API key), shown on the field. */
	let searchError = $state<string | null>(null)
	let busy = false
	/** OpenStreetMap is searched on request only (its usage policy forbids searching as you type). */
	const onRequest = () => places.searchesOnRequest
	/** While the field isn't being edited it shows the address short (displayAddress); editing shows it all. */
	let focused = $state(false)

	let input: HTMLInputElement
	let suggest: PlaceSuggest | undefined

	Object.assign(
		untrack(() => handle),
		{
			setValue: (next: unknown) => {
				text = asText(next)
				saved = text
			},
			focus: (mode: 'both' | 'start' | 'end' = 'both') => {
				if (!input) return
				input.focus()
				if (mode === 'start') input.setSelectionRange(0, 0)
				else if (mode === 'end') input.setSelectionRange(input.value.length, input.value.length)
				else input.select()
			}
		} satisfies LocationEditorHandle
	)

	function commit() {
		// A pick saves the place itself.
		if (busy) return
		const next = closeLink(text.trim())
		text = next
		if (next === saved) return
		saved = next
		onchange(next || null)
	}

	async function pick(suggestion: PlaceSuggestion) {
		text = suggestion.address
		busy = true
		try {
			const address = await onpick(suggestion)
			if (address !== null) {
				text = address
				saved = address
			} else text = saved
		} finally {
			busy = false
		}
	}

	async function pickNote(suggestion: NoteLocationSuggestion) {
		busy = true
		try {
			const linkText = await onpicknote(suggestion)
			if (linkText !== null) {
				text = linkText
				saved = linkText
			} else text = saved
		} finally {
			busy = false
		}
	}

	/** Text after `[[` names a note; it's never searched for as an address. */
	const isLinkText = () => linkQuery(text) !== null

	function search() {
		if (text.trim().length < 3 || isLinkText()) return
		input.focus()
		suggest?.searchNow()
	}

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	$effect(() => {
		const created = new PlaceSuggest(
			app,
			input,
			places,
			pick,
			(message) => (searchError = message),
			// Not when the field just gets focus with the saved address in it (fewer than 3 letters of an
			// address aren't searched either).
			(query) => query.trim() !== saved,
			notes,
			pickNote
		)
		suggest = created
		return () => created.close()
	})
</script>

<div class="oxidian-location-property">
	{#if link}
		<!-- The address comes from another note: this opens it. -->
		<button
			class="clickable-icon oxidian-location-note-link"
			aria-label={target ? `Linked to ${target.note}. Click to open it.` : `Linked to "${link.target}"`}
			data-tooltip-position="top"
			{@attach icon('lucide-corner-up-left')}
			onclick={(event) => opennote(text.trim(), event)}
			onauxclick={(event) => event.button === 1 && opennote(text.trim(), event)}
		></button>
	{/if}
	<input
		bind:this={input}
		class={[
			'metadata-input',
			'metadata-input-text',
			'oxidian-location-property-input',
			{ 'is-invalid': !!searchError || (brokenLink && !focused) }
		]}
		type="text"
		placeholder={places.hasGoogle ? 'Search Google Maps' : 'Search for an address'}
		aria-label={searchError
			? `Location: search failed: ${searchError}`
			: link && brokenLink
				? `Location: no note "${link.target}" with a location`
				: target
					? `Location: ${target.address} (from ${target.note})`
					: 'Location'}
		spellcheck="false"
		value={focused ? text : shown}
		oninput={(event) => {
			text = event.currentTarget.value
			searchError = null
		}}
		onfocus={(event) => {
			focused = true
			// Show the whole address to edit, keeping what Obsidian selected (all of it, start or end).
			const el = event.currentTarget
			const all = el.selectionStart === 0 && el.selectionEnd === el.value.length
			const atStart = el.selectionEnd === 0
			el.value = text
			if (all) el.select()
			else if (atStart) el.setSelectionRange(0, 0)
			else el.setSelectionRange(text.length, text.length)
		}}
		onblur={() => {
			focused = false
			commit()
		}}
		onkeydown={(event) => {
			if (event.isComposing) return
			if (event.key === 'Enter' && !event.defaultPrevented) {
				event.preventDefault()
				const current = text.trim()
				// OpenStreetMap: the first Enter searches; Enter again (without picking) keeps the text as typed.
				if (
					onRequest() &&
					!isLinkText() &&
					current.length >= 3 &&
					current !== saved &&
					suggest?.searchedText !== current
				) {
					search()
					return
				}
				commit()
				onblur()
			} else if (event.key === 'Escape' && !event.defaultPrevented) {
				// (An open suggestion list handles Escape itself, to just close the list.)
				event.preventDefault()
				text = saved
				onblur()
			}
		}}
	/>
	{#if onRequest() && !link && !isLinkText()}
		<button
			class="clickable-icon"
			aria-label="Search for this address"
			{@attach icon('lucide-search')}
			onmousedown={(event) => event.preventDefault()}
			onclick={search}
		></button>
	{/if}
	{#if text.trim() && !brokenLink && !(isLinkText() && !link)}
		<button
			class="clickable-icon"
			aria-label="Open in Google Maps"
			{@attach icon('lucide-map')}
			onclick={() => open(text.trim())}
		></button>
	{/if}
</div>
