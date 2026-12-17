<!--
	The Schedule (list) widget's body (AgendaWidget.kt): today's heading as its header, the Deadlines section
	(bars or one row of rings, "+N more"), then today's events and a heading per later day within `days`.
-->
<script lang="ts">
	import type { WidgetOptions } from '#lib/native/contract.ts'
	import DeadlineBarRow from './DeadlineBarRow.svelte'
	import EventLine from './EventLine.svelte'
	import RingRow from './RingRow.svelte'
	import { dayHeading, moreLine, pickDeadlines, SAMPLE_DEADLINES, scheduleDays, scheduleSection } from './sample.ts'

	/** What the Schedule preview follows. */
	interface Props {
		/** The widget's options: `days` and every deadline option but `alwaysRings` and `monthStyle`. */
		options: WidgetOptions
		/** The preview's today. */
		today: Date
	}

	let { options, today }: Props = $props()

	const section = $derived(scheduleSection(pickDeadlines(SAMPLE_DEADLINES, options.deadlines), options.deadlines))
	const more = $derived(section ? moreLine(section.folded) : null)
	const days = $derived(scheduleDays(options.days, today))
</script>

<div class="header">{dayHeading(today, today)}</div>

{#if section}
	<div class="label">DEADLINES</div>
	{#if section.rings}
		<RingRow deadlines={section.shown} />
	{:else}
		{#each section.shown as deadline (deadline.title)}
			<DeadlineBarRow {deadline} />
		{/each}
	{/if}
	{#if more}<div class="more">{more}</div>{/if}
	<div class="section-end"></div>
{/if}

{#each days as day, index (index)}
	{#if day.heading}
		<div class="day">{day.heading}</div>
	{/if}
	{#each day.events as event (event.title)}
		<EventLine {event} />
	{/each}
{/each}

<style>
	.header {
		padding-bottom: 4px;
		font-size: 14px;
		font-weight: 700;
	}

	.label {
		color: #a4a4a8;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.06em;
	}

	.more {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: #a4a4a8;
		font-size: 11px;
	}

	/* `SECTION_DIVIDER` in AgendaWidget.kt: a little brighter than the days' dividers. */
	.section-end {
		height: 1px;
		margin: 4px 0 2px;
		background: rgb(255 255 255 / 0.33);
	}

	/* A later day's heading, with the days' divider (`WidgetColors.divider`) above it. */
	.day {
		margin-top: 3px;
		padding-top: 4px;
		border-top: 1px solid rgb(255 255 255 / 0.2);
		font-size: 12px;
		font-weight: 700;
	}
</style>
