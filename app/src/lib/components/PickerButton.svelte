<!--
	@component
	A big tappable date or time ("Wed, Dec 9" / "20:00", as in Samsung's form) that opens the
	phone's own date or time picker. The real <input> is kept for the value and for keyboards.
-->
<script lang="ts">
	interface Props {
		kind: 'date' | 'time'
		/** `YYYY-MM-DD` or `HH:MM`. */
		value: string
		/** What's shown ("Wed, Dec 9", "8:00 PM"). */
		text: string
		/** The accessible name ("Start date"). */
		label: string
		invalid?: boolean
		onchange?: (value: string) => void
	}

	let { kind, value = $bindable(), text, label, invalid = false, onchange }: Props = $props()
	let input = $state<HTMLInputElement>()

	function open() {
		try {
			input?.showPicker()
		} catch (error) {
			// RECOVER: an engine without showPicker (or one refusing it) still has the focused input.
			console.warn('[oxidian-companion] showPicker unavailable; focusing the input instead', error)
			input?.focus()
		}
	}
</script>

<span class="picker" class:invalid>
	<button type="button" class="face" onclick={open} aria-label="{label}: {text}">{text}</button>
	<input
		bind:this={input}
		type={kind}
		{value}
		aria-label={label}
		tabindex="-1"
		onchange={(e) => {
			if (!e.currentTarget.value) return
			value = e.currentTarget.value
			onchange?.(value)
		}}
	/>
</span>

<style>
	.picker {
		position: relative;
		display: inline-block;
	}
	.face {
		min-height: 44px;
		padding: 4px 8px;
		border: none;
		border-radius: var(--radius-s);
		background: transparent;
		font-size: 19px;
		cursor: pointer;
	}
	.face:active {
		background: var(--surface-2);
	}
	.invalid .face {
		color: var(--danger);
		text-decoration: line-through;
	}
	input {
		position: absolute;
		inset: 0;
		opacity: 0;
		pointer-events: none;
	}
</style>
