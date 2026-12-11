<!--
	@component
	One row of a list or form: an icon, a label with an optional detail line, and something on the
	right (a switch, a value, a button). With `onclick` the whole row is a button.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import Icon from './Icon.svelte'
	import type { IconName } from './icons'

	interface Props {
		icon?: IconName
		/** A colour dot instead of the icon (an event's or a setting's colour). */
		dot?: string
		label: string
		detail?: string | null
		/** Shows the label dimmed, like a form field's placeholder. */
		placeholder?: boolean
		/** Marks the detail as a warning or error. */
		tone?: 'normal' | 'warning' | 'danger'
		onclick?: () => void
		trailing?: Snippet
	}

	let { icon, dot, label, detail = null, placeholder = false, tone = 'normal', onclick, trailing }: Props = $props()
</script>

{#snippet body()}
	<span class="lead" aria-hidden="true">
		{#if dot}<span class="dot" style:background={dot}></span>{:else if icon}<Icon name={icon} />{/if}
	</span>
	<span class="text">
		<span class="label" class:placeholder>{label}</span>
		{#if detail}<span class="detail {tone}">{detail}</span>{/if}
	</span>
	{#if trailing}<span class="trailing">{@render trailing()}</span>{/if}
{/snippet}

{#if onclick}
	<button type="button" class="row" {onclick}>{@render body()}</button>
{:else}
	<div class="row">{@render body()}</div>
{/if}

<style>
	.row {
		display: flex;
		align-items: center;
		gap: 16px;
		width: 100%;
		min-height: 56px;
		padding: 8px 16px;
		border: none;
		background: transparent;
		text-align: left;
	}
	button.row {
		cursor: pointer;
		border-radius: var(--radius-m);
	}
	button.row:active {
		background: var(--surface-2);
	}
	.lead {
		width: 24px;
		display: grid;
		place-items: center;
		color: var(--muted);
		flex: none;
	}
	.lead:empty {
		display: none;
	}
	.dot {
		width: 16px;
		height: 16px;
		border-radius: 50%;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.label {
		font-size: 16px;
		overflow-wrap: anywhere;
	}
	.placeholder {
		color: var(--faint);
	}
	.detail {
		font-size: 14px;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.detail.warning {
		color: var(--warning);
	}
	.detail.danger {
		color: var(--danger);
	}
	.trailing {
		flex: none;
		display: flex;
		align-items: center;
		gap: 4px;
	}
</style>
