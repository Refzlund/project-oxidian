<!--
	@component
	A text field inside a settings card: a small label, the text on an underline, a note under it. Saves when
	left (`onchange`), not on every key.
-->
<script lang="ts">
	interface Props {
		label: string
		value: string
		placeholder?: string
		/** A note under the field. */
		hint?: string | null
		onchange: (value: string) => void
	}

	let { label, value = $bindable(), placeholder, hint, onchange }: Props = $props()
	const id = $props.id()
</script>

<div class="field">
	<label for={id}>{label}</label>
	<input
		{id}
		type="text"
		autocapitalize="off"
		autocomplete="off"
		spellcheck="false"
		{placeholder}
		bind:value
		aria-describedby={hint ? `${id}-hint` : undefined}
		onchange={() => onchange(value)}
	/>
	{#if hint}<p id="{id}-hint" class="hint">{hint}</p>{/if}
</div>

<style>
	.field {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 14px 22px;
	}
	label {
		font-size: 14px;
		color: var(--muted);
	}
	input {
		min-height: 40px;
		padding: 0;
		border: none;
		border-bottom: 2px solid var(--primary);
		background: transparent;
		font-size: 17px;
		outline: none;
	}
	input::placeholder {
		color: var(--faint);
	}
	.hint {
		margin: 6px 0 0;
		font-size: 13px;
		color: var(--muted);
	}
</style>
