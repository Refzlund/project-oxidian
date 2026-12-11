<script lang="ts">
	interface Props {
		checked: boolean
		label: string
		onchange: (checked: boolean) => void
	}

	let { checked, label, onchange }: Props = $props()

	const toggle = () => onchange(!checked)
</script>

<div
	class={['checkbox-container', { 'is-enabled': checked }]}
	role="switch"
	aria-checked={checked}
	aria-label={label}
	tabindex="0"
	onclick={toggle}
	onkeydown={(event) => {
		if (event.key === ' ' || event.key === 'Enter') {
			event.preventDefault()
			toggle()
		}
	}}
>
	<input type="checkbox" tabindex="-1" {checked} aria-hidden="true" />
</div>
