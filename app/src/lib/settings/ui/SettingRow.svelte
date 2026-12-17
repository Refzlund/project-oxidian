<!--
	@component
	One setting in a group's card: an optional grey icon (or a colour dot), the label, a line under it, and
	something at the right (a switch, a value, a stepper). With `onclick` the whole row is a button. A control
	that needs the full width (chips, a slider, a field) goes in `children`, under the label.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import Icon from '#lib/components/Icon.svelte'
	import type { IconName } from '#lib/components/icons.ts'

	interface Props {
		icon?: IconName
		label: string
		/** The line under the label. */
		detail?: string | null
		/**
		 * How the line reads: `muted` explains, `value` is the setting's current value (in colour, tap to
		 * change), `warning` and `danger` say something is wrong.
		 */
		tone?: 'muted' | 'value' | 'warning' | 'danger'
		/** The label itself in the danger colour, centred: a destructive command (Unpair). */
		danger?: boolean
		onclick?: () => void
		trailing?: Snippet
		/** A full-width control under the label (never with `onclick`: a button can't hold controls). */
		children?: Snippet
	}

	let { icon, label, detail = null, tone = 'muted', danger = false, onclick, trailing, children }: Props = $props()
</script>

{#snippet main()}
	<span class="main">
		{#if icon}<span class="lead" aria-hidden="true"><Icon name={icon} /></span>{/if}
		<span class="text">
			<span class="label" class:danger>{label}</span>
			{#if detail}<span class="detail {tone}">{detail}</span>{/if}
		</span>
		{#if trailing}<span class="trailing">{@render trailing()}</span>{/if}
	</span>
{/snippet}

{#if onclick}
	<button type="button" class="row" {onclick}>{@render main()}</button>
{:else}
	<div class="row">
		{@render main()}
		{#if children}<div class="below">{@render children()}</div>{/if}
	</div>
{/if}

<style>
	.row {
		display: block;
		width: 100%;
		padding: 14px 22px;
		border: none;
		background: transparent;
		text-align: left;
	}
	button.row {
		cursor: pointer;
	}
	button.row:active {
		background: var(--surface-2);
	}
	.main {
		display: flex;
		align-items: center;
		gap: 22px;
		min-height: 44px;
	}
	.lead {
		display: grid;
		place-items: center;
		flex: none;
		color: var(--muted);
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.label {
		font-size: 17px;
		overflow-wrap: anywhere;
	}
	.label.danger {
		color: var(--danger);
		font-weight: 600;
		text-align: center;
	}
	.detail {
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	.detail.muted {
		color: var(--muted);
	}
	.detail.value {
		color: var(--primary);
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
		gap: 8px;
	}
	.below {
		margin-top: 12px;
	}
</style>
