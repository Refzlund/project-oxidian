<!--
	@component
	A switch. `label` names it for screen readers when no visible label sits beside it.
-->
<script lang="ts">
	interface Props {
		checked: boolean
		label: string
		disabled?: boolean
		onchange?: (checked: boolean) => void
	}

	let { checked = $bindable(), label, disabled = false, onchange }: Props = $props()
</script>

<button
	type="button"
	role="switch"
	class="toggle"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	onclick={() => {
		checked = !checked
		onchange?.(checked)
	}}
>
	<span class="thumb"></span>
</button>

<style>
	.toggle {
		position: relative;
		width: 52px;
		height: 32px;
		flex: none;
		border-radius: 16px;
		border: 2px solid var(--outline);
		background: var(--surface-3);
		cursor: pointer;
		transition: background 150ms;
	}
	.thumb {
		position: absolute;
		top: 4px;
		left: 4px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--muted);
		transition: transform 150ms, background 150ms;
	}
	.toggle[aria-checked='true'] {
		background: var(--primary);
		border-color: var(--primary);
	}
	.toggle[aria-checked='true'] .thumb {
		transform: translateX(20px);
		background: var(--on-primary);
	}
	.toggle:disabled {
		opacity: 0.4;
	}
</style>
