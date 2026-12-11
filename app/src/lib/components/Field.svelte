<!--
	@component
	A labelled text input (text, date, time, number, search, url). The label sits above; an
	error replaces the hint and marks the field.
-->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements'

	interface Props extends Omit<HTMLInputAttributes, 'value'> {
		label: string
		value: string
		hint?: string
		error?: string | null
		/** Hides the label visually (it still names the input). */
		bare?: boolean
	}

	let { label, value = $bindable(), hint, error = null, bare = false, id, ...rest }: Props = $props()
	const fallbackId = `field-${Math.random().toString(36).slice(2, 8)}`
	const inputId = $derived(id ?? fallbackId)
</script>

<div class="field" class:invalid={!!error}>
	<label for={inputId} class:visually-hidden={bare}>{label}</label>
	<input id={inputId} bind:value aria-invalid={!!error} aria-describedby={error || hint ? `${inputId}-note` : undefined} {...rest} />
	{#if error}
		<p id="{inputId}-note" class="note error">{error}</p>
	{:else if hint}
		<p id="{inputId}-note" class="note">{hint}</p>
	{/if}
</div>

<style>
	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	label {
		font-size: 13px;
		font-weight: 600;
		color: var(--muted);
	}
	input {
		min-height: 48px;
		padding: 0 14px;
		border-radius: var(--radius-s);
		border: 1px solid var(--outline);
		background: var(--bg);
	}
	input:focus {
		outline: none;
		border-color: var(--primary);
		box-shadow: 0 0 0 1px var(--primary);
	}
	.invalid input {
		border-color: var(--danger);
	}
	.note {
		margin: 0;
		font-size: 13px;
		color: var(--muted);
	}
	.error {
		color: var(--danger);
	}
</style>
