<!--
	The Event card at the top of an event note's Properties (see card-summary.ts): the event in a few
	lines. Clicking it (or Enter on it) opens the calendar's editor; the properties below stay
	Obsidian's own and can still be edited by hand.
-->
<script lang="ts">
	import type { Place } from '../../locations/geo'
	import { icon } from '../views/icon'
	import type { CardSummary, OverdueBanner } from './card-summary'

	interface Props {
		summary: CardSummary
		/** The event's location as shown, and where it is for the map (null when Locations is off). */
		place: { label: string; place: Place | null } | null
		onedit: () => void
		onmap: (place: Place) => void
		/** Set while the note is an overdue deadline: the banner above the card. */
		overdue?: OverdueBanner | null
		/** Marks the deadline done (its `Done` property). */
		ondone?: () => void
	}

	let { summary, place, onedit, onmap, overdue = null, ondone }: Props = $props()

	function key(e: KeyboardEvent) {
		if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
		e.preventDefault()
		onedit()
	}
</script>

{#if overdue}
	<div class="oxc-overdue" style:--oxc-card-color={summary.color} role="status">
		<div class="oxc-overdue-head">
			<span class="oxc-overdue-flag" aria-hidden="true">⚑</span>
			<span class="oxc-overdue-late">{overdue.late}</span>
			<span class="oxc-overdue-due">{overdue.due}</span>
		</div>
		<div class="oxc-overdue-line">{overdue.leadUp}</div>
		<div class="oxc-overdue-actions">
			<button class="mod-cta" onclick={() => ondone?.()}>Mark done</button>
			<button onclick={onedit}>New date…</button>
		</div>
	</div>
{/if}

<div class="oxc-card" role="button" tabindex="0" aria-label="Edit event" style:--oxc-card-color={summary.color} onclick={onedit} onkeydown={key}>
	<div class="oxc-card-head">
		<span class="oxc-card-when">{summary.when}</span>
		<span class="oxc-card-edit" {@attach icon('lucide-pencil')}></span>
	</div>
	{#if summary.repeat}
		<div class="oxc-card-line"><span class="oxc-card-icon" {@attach icon('lucide-repeat')}></span>{summary.repeat}</div>
	{/if}
	{#if summary.paused || summary.changed}
		<div class="oxc-card-line oxc-card-sub">{[summary.paused, summary.changed].filter(Boolean).join(' · ')}</div>
	{/if}
	{#if summary.reminders}
		<div class="oxc-card-line"><span class="oxc-card-icon" {@attach icon('lucide-bell')}></span>{summary.reminders}</div>
	{/if}
	{#if place}
		{@const where = place.place}
		<div class="oxc-card-line">
			<span class="oxc-card-icon" {@attach icon('lucide-map-pin')}></span>
			<span class="oxc-card-place">{place.label}</span>
			{#if where}
				<button
					class="clickable-icon oxc-card-map"
					aria-label="Show on map"
					onclick={(e) => {
						e.stopPropagation()
						onmap(where)
					}}
					{@attach icon('lucide-map')}
				></button>
			{/if}
		</div>
	{/if}
	{#if summary.calendar}
		<div class="oxc-card-line"><span class="oxc-card-dot"></span>{summary.calendar}</div>
	{/if}
	{#if summary.problems.length}
		<div class="oxc-card-line oxc-card-problem">
			<span class="oxc-card-icon" {@attach icon('lucide-alert-triangle')}></span>
			Some properties couldn't be read: {summary.problems.join(', ')}
		</div>
	{/if}
</div>

<style>
	/* The overdue banner: in the deadline's own colour; only the solid pill is red (never a red outline). */
	.oxc-overdue {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
		margin: 0 0 var(--size-4-2);
		padding: var(--size-4-2) var(--size-4-3);
		border-left: 4px solid var(--oxc-card-color);
		border-radius: var(--radius-m);
		background: color-mix(in srgb, var(--oxc-card-color) 14%, var(--background-secondary));
		font-size: var(--font-ui-small);
	}
	.oxc-overdue-head {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		font-weight: var(--font-semibold);
		color: var(--text-normal);
	}
	.oxc-overdue-flag {
		color: var(--oxc-card-color);
	}
	.oxc-overdue-late {
		padding: 0 7px;
		border-radius: 9px;
		line-height: 18px;
		font-size: var(--font-ui-smaller);
		background: #ff4d5e;
		color: #ffffff;
	}
	.oxc-overdue-line {
		color: var(--text-muted);
	}
	.oxc-overdue-actions {
		display: flex;
		gap: var(--size-4-2);
		margin-top: var(--size-4-1);
	}
	.oxc-card {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
		margin: 0 0 var(--size-4-3);
		padding: var(--size-4-2) var(--size-4-3);
		border: 1px solid var(--background-modifier-border);
		border-left: 4px solid var(--oxc-card-color);
		border-radius: var(--radius-m);
		background: var(--background-secondary);
		font-size: var(--font-ui-small);
		cursor: var(--cursor);
	}
	.oxc-card:hover {
		border-color: var(--background-modifier-border-hover);
		border-left-color: var(--oxc-card-color);
	}
	.oxc-card:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}
	.oxc-card-head {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-card-when {
		flex: 1;
		font-weight: var(--font-semibold);
		color: var(--text-normal);
	}
	.oxc-card-edit {
		display: inline-flex;
		color: var(--text-faint);
		--icon-size: var(--icon-xs);
	}
	.oxc-card:hover .oxc-card-edit {
		color: var(--text-muted);
	}
	.oxc-card-line {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		color: var(--text-muted);
	}
	.oxc-card-sub {
		padding-left: calc(var(--icon-xs) + var(--size-4-2));
		color: var(--text-faint);
	}
	.oxc-card-icon {
		display: inline-flex;
		flex: none;
		color: var(--text-faint);
		--icon-size: var(--icon-xs);
	}
	.oxc-card-place {
		overflow-wrap: anywhere;
	}
	.oxc-card-map {
		padding: 2px;
		--icon-size: var(--icon-xs);
	}
	.oxc-card-dot {
		flex: none;
		width: var(--icon-xs);
		height: var(--icon-xs);
		border-radius: 50%;
		background: var(--oxc-card-color);
	}
	.oxc-card-problem {
		color: var(--text-warning);
	}
</style>
