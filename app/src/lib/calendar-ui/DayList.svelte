<!--
	@component
	The events of the day tapped in the month, listed under it (Samsung's picture): the day's
	number and weekday, its events, and its handwriting with a button to write on it.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { weekday, type Day } from '@oxidian/calendar'
	import { byDay, occurrencesIn } from '../calendar/entries'
	import { relativeDayText, WEEKDAY_SHORT } from '../calendar/format'
	import IconButton from '../components/IconButton.svelte'
	import InkView from '../components/InkView.svelte'
	import { app } from '../state.svelte'
	import EventRow from './EventRow.svelte'

	interface Props {
		day: Day
	}

	let { day }: Props = $props()
	const list = $derived(byDay(occurrencesIn(app.entries, day, day, app.zone), day, day).get(day) ?? [])
	const ink = $derived(app.ink.get(day) ?? [])
</script>

<section class="day-list" aria-label="Events on {day}">
	<header>
		<p class="date"><span class="number">{+day.slice(8)}</span> <span class="weekday">{WEEKDAY_SHORT[weekday(day) - 1].toUpperCase()}</span></p>
		<span class="relative">{relativeDayText(day, app.today)}</span>
		<IconButton icon="pen" label="Write on this day" onclick={() => void goto(`/write?day=${day}`)} />
		<IconButton icon="plus" label="New event on this day" onclick={() => void goto(`/edit?day=${day}`)} />
	</header>
	{#each list as placed (placed.entry.item.fileId + placed.occ.original)}
		<EventRow {placed} {day} />
	{:else}
		{#if !ink.length}<p class="empty">No events</p>{/if}
	{/each}
	{#each ink as one (one.entry.item.fileId)}
		<button type="button" class="ink" aria-label="Handwriting on {day}. Open to write." onclick={() => void goto(`/write?day=${day}`)}>
			<InkView ink={one.ink} />
		</button>
	{/each}
</section>

<style>
	.day-list {
		padding: 8px 8px 120px;
	}
	header {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 4px 4px 4px 16px;
	}
	.date {
		margin: 0;
		display: flex;
		align-items: baseline;
		gap: 8px;
	}
	.number {
		font-size: 34px;
		font-weight: 700;
		line-height: 1;
	}
	.weekday {
		font-weight: 700;
	}
	.relative {
		flex: 1;
		color: var(--muted);
		font-size: 14px;
		padding-left: 8px;
	}
	.empty {
		margin: 16px;
		color: var(--muted);
	}
	.ink {
		display: block;
		width: calc(100% - 32px);
		height: 140px;
		margin: 8px 16px;
		padding: 8px;
		border: 1px dashed var(--outline);
		border-radius: var(--radius-m);
		background: var(--surface);
		cursor: pointer;
	}
</style>
