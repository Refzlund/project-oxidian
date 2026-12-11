<!--
	A text field of several lines for a setting (as `TextInput` is for one line): what is typed goes to
	`onchange` as it is typed.
-->
<script lang="ts">
	interface Props {
		value: string
		label: string
		placeholder?: string
		/** Lines shown before it scrolls. */
		rows?: number
		onchange: (value: string) => void
	}

	let { value, label, placeholder, rows = 4, onchange }: Props = $props()
</script>

<textarea spellcheck="false" aria-label={label} {rows} {value} {placeholder} oninput={(event) => onchange(event.currentTarget.value)}></textarea>
