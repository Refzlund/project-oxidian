<!--
	The inside of a deadline's tag in the month view: ⚑ and the name, the countdown on the right (a red
	"2d late" pill when overdue), and a thin bar for the share of the lead-up used. The element around it
	draws the stripe in the entry's own colour (`.oxc-deadline` in MonthRow).
-->
<script lang="ts">
	import type { DeadlineState } from '@oxidian/calendar'
	import type { EntryStyle } from '@oxidian/calendar'
	import EntryTitle from './EntryTitle.svelte'

	interface Props {
		deadline: DeadlineState
		title: string
		style?: EntryStyle | null
		/** The start time, for a timed deadline ("09:00"), or null. */
		time?: string | null
	}

	let { deadline, title, style = null, time = null }: Props = $props()

	/** The urgency colour, or the muted text colour while it's far off. */
	const urgency = $derived(deadline.color ?? 'var(--text-muted)')
</script>

<span class="oxc-dl-flag" aria-hidden="true">⚑</span>
{#if time}<span class="oxc-dl-time">{time}</span>{/if}
<span class="oxc-dl-title"><EntryTitle text={title} {style} /></span>
{#if deadline.stage === 'overdue'}
	<span class="oxc-dl-late">{deadline.countdown}</span>
{:else}
	<span class="oxc-dl-count" style:color={urgency}>{deadline.countdown}</span>
{/if}
<span class="oxc-dl-track" aria-hidden="true"><span class="oxc-dl-fill" style:width="{Math.round(deadline.progress * 100)}%" style:background={urgency}></span></span>

<style>
	.oxc-dl-flag {
		flex: none;
		color: var(--oxc-color);
	}
	.oxc-dl-time {
		flex: none;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.oxc-dl-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.oxc-dl-count {
		flex: none;
		font-weight: var(--font-semibold);
		font-variant-numeric: tabular-nums;
	}
	/* Overdue keeps the entry's own colour; only this solid pill says it's late (never a red outline). */
	.oxc-dl-late {
		flex: none;
		padding: 0 5px;
		border-radius: 7px;
		line-height: 14px;
		font-size: 0.85em;
		font-weight: var(--font-semibold);
		background: #ff4d5e;
		color: #ffffff;
	}
	.oxc-dl-track {
		position: absolute;
		left: 6px;
		right: 4px;
		bottom: 1px;
		height: 2px;
		border-radius: 1px;
		background: color-mix(in srgb, var(--text-muted) 25%, transparent);
		overflow: hidden;
	}
	.oxc-dl-fill {
		display: block;
		height: 100%;
	}
</style>
