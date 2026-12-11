<!--
	The Properties panel's editor for `Repeat`: the repeat list for the note's start
	day, and the text itself, which may be typed. Text the engine can't read is kept
	as typed and underlined in red (the event then shows once).
-->
<script lang="ts" module>
	/** What Obsidian can call on a rendered property editor. */
	export interface RepeatEditorHandle {
		setValue(value: unknown): void
		focus(mode?: 'both' | 'start' | 'end'): void
	}
</script>

<script lang="ts">
	import { parseRule } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import { choiceFor, repeatChoices } from './repeat-model'

	interface Props {
		value: unknown
		/** The note's start day, read when the list is opened (null without a Start: no weekday presets). */
		start: () => string | null
		onchange: (text: string | null) => void
		onblur: () => void
		handle: Partial<RepeatEditorHandle>
	}

	let { value, start, onchange, onblur, handle }: Props = $props()

	const asText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
	let text = $state(untrack(() => asText(value)))
	let saved = untrack(() => asText(value))
	let day = $state(untrack(() => start()))
	let input: HTMLInputElement

	const invalid = $derived(!!text.trim() && !parseRule(text))
	const choices = $derived(day ? repeatChoices(day, text) : [{ label: "Don't repeat", value: '' }])
	const selected = $derived(day ? choiceFor(day, text) : text.trim() ? '\u0000typed' : '')

	Object.assign(
		untrack(() => handle),
		{
			setValue: (next: unknown) => {
				text = asText(next)
				saved = text
			},
			focus: (mode: 'both' | 'start' | 'end' = 'both') => {
				input?.focus()
				if (mode === 'start') input?.setSelectionRange(0, 0)
				else if (mode === 'end') input?.setSelectionRange(input.value.length, input.value.length)
				else input?.select()
			}
		} satisfies RepeatEditorHandle
	)

	function commit() {
		const next = text.trim()
		if (next === saved.trim()) return
		saved = next
		onchange(next || null)
	}
</script>

<div class="oxc-repeat-property">
	<select
		class="dropdown"
		aria-label="Repeat"
		value={selected}
		onfocus={() => (day = start())}
		onchange={(event) => {
			text = event.currentTarget.value
			commit()
		}}
	>
		{#each choices as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
		{#if !day && text.trim()}<option value={'\u0000typed'}>{text}</option>{/if}
	</select>
	<input
		bind:this={input}
		type="text"
		class={['metadata-input', 'metadata-input-text', { 'is-invalid': invalid }]}
		placeholder="Every 2 weeks on Mon"
		aria-label={invalid ? 'Repeat: not understood, kept as typed' : 'Repeat rule'}
		spellcheck="false"
		bind:value={text}
		onblur={commit}
		onkeydown={(event) => {
			if (event.isComposing) return
			if (event.key === 'Enter') {
				event.preventDefault()
				commit()
				onblur()
			} else if (event.key === 'Escape') {
				event.preventDefault()
				text = saved
				onblur()
			}
		}}
	/>
</div>

<style>
	.oxc-repeat-property {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-1);
		width: 100%;
		align-items: center;
	}
	.oxc-repeat-property input {
		flex: 1;
		min-width: 8em;
	}
	.is-invalid {
		text-decoration: underline wavy var(--text-error);
		text-underline-offset: 3px;
	}
</style>
