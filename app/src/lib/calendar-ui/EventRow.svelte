<!--
	@component
	One occurrence in a list (a day's events, the schedule, search results): its time, its
	colour bar, its title, and its times and place underneath; a deadline's countdown on the right
	when this is the occurrence that's due. Opens the event.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { parts } from '@oxidian/calendar'
	import { deadlineOfPlaced } from '../calendar/deadlines'
	import type { Placed } from '../calendar/entries'
	import { occurrenceTimes, timeText } from '../calendar/format'
	import { app } from '../state.svelte'
	import DeadlineTag from './DeadlineTag.svelte'

	interface Props {
		placed: Placed
		/** The day this row is listed under (a multi-day event shows "All day" / "Ends 10:00" there). */
		day?: string
		/** Shows the date under the title (search results). */
		dated?: string
	}

	let { placed, day, dated }: Props = $props()
	const occ = $derived(placed.occ)
	const event = $derived(placed.entry.event)

	const lead = $derived.by(() => {
		if (occ.allDay) return 'All day'
		if (day && occ.start < day) return occ.end === day ? `Until ${timeText(occ.endMinutes ?? 0, app.clock)}` : 'All day'
		return timeText(occ.startMinutes ?? 0, app.clock)
	})
	const location = $derived(placed.entry.item.linkedLocation?.address ?? event.location?.replace(/^\[\[|\]\]$/g, '') ?? null)
	const detail = $derived([dated, occurrenceTimes(occ, app.clock, parts(app.today).y), location].filter(Boolean).join(' · '))
	const title = $derived(placed.entry.label || '(No title)')
	const deadline = $derived(deadlineOfPlaced(app.deadlines, placed))
	const href = $derived(`/event?id=${encodeURIComponent(placed.entry.item.fileId)}&o=${occ.original}`)
</script>

<button type="button" class="event-row" onclick={() => void goto(href)}>
	<span class="time">{lead}</span>
	<span class="bar" style:background={placed.entry.color} aria-hidden="true"></span>
	<span class="text">
		<span class="title" class:untitled={!placed.entry.label}>{title}</span>
		<span class="detail">{detail}</span>
	</span>
	{#if deadline}<span class="deadline"><DeadlineTag {deadline} /></span>{/if}
	{#if event.rule}<span class="repeat" aria-label="Repeats" title="Repeats">↻</span>{/if}
</button>

<style>
	.event-row {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		width: 100%;
		min-height: 60px;
		padding: 10px 16px;
		border: none;
		background: transparent;
		text-align: left;
		cursor: pointer;
		border-radius: var(--radius-m);
	}
	.event-row:active {
		background: var(--surface-2);
	}
	.time {
		width: 62px;
		flex: none;
		padding-top: 2px;
		font-weight: 600;
		font-size: 15px;
		font-variant-numeric: tabular-nums;
	}
	.bar {
		width: 4px;
		align-self: stretch;
		min-height: 36px;
		border-radius: 2px;
		flex: none;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.title {
		font-size: 17px;
		overflow-wrap: anywhere;
	}
	.untitled {
		color: var(--muted);
		font-style: italic;
	}
	.detail {
		font-size: 14px;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.repeat {
		color: var(--muted);
		padding-top: 2px;
	}
	.deadline {
		padding-top: 3px;
	}
</style>
