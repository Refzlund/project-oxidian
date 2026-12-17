<!--
	A calendar view as mounted in a base: the toolbar, the layout on screen (day, week, month or
	schedule), and what floats
	over them (an event's preview, a day's full list, the ghost of a dragged event).
-->
<script lang="ts">
	import { longDate } from './format'
	import DayList from './DayList.svelte'
	import EventPreview from './EventPreview.svelte'
	import type { CalendarModel } from './model.svelte'
	import MonthView from './MonthView.svelte'
	import { byDay, textOn } from './occurrences'
	import Popover from './Popover.svelte'
	import ScheduleView from './ScheduleView.svelte'
	import Toolbar from './Toolbar.svelte'
	import WeekView from './WeekView.svelte'
	import { openInkWriter } from '../ink/writer'

	interface Props {
		model: CalendarModel
	}

	let { model }: Props = $props()

	let root: HTMLDivElement | undefined = $state()
	const origin = () => root
	const closePopover = () => (model.popover = null)
	const bounds = $derived({ width: model.width, height: model.height })
</script>

<div class="oxc-root" bind:this={root} bind:clientWidth={model.width} bind:clientHeight={model.height}>
	<Toolbar {model} onwrite={model.mode === 'month' ? () => openInkWriter(model.host, model.focusDay()) : undefined} />
	<div class="oxc-body">
		{#if model.mode === 'month'}
			<MonthView {model} {origin} />
		{:else if model.mode === 'week' || model.mode === 'day'}
			<WeekView {model} {origin} />
		{:else}
			<ScheduleView {model} {origin} />
		{/if}
	</div>

	{#if model.popover?.kind === 'event'}
		{@const shown = model.popover.shown}
		<Popover x={model.popover.x} y={model.popover.y} {bounds} label="Event" onclose={closePopover} onenter={(e) => model.openNote(shown.entry.file, e)} onagain={(e) => model.openNote(shown.entry.file, e)}>
			<EventPreview {model} {shown} />
		</Popover>
	{:else if model.popover?.kind === 'day'}
		{@const day = model.popover.day}
		<Popover x={model.popover.x} y={model.popover.y} {bounds} label={longDate(day)} onclose={closePopover}>
			<div class="oxc-daypop-head">{longDate(day)}</div>
			<DayList {model} {day} items={byDay(model.between(day, day), day, day).get(day) ?? []} {origin} />
		</Popover>
	{/if}

	{#if model.ghost}
		<div class="oxc-ghost" style:left="{model.ghost.x + 12}px" style:top="{model.ghost.y + 8}px" style:--oxc-color={model.ghost.color} style:color={textOn(model.ghost.color)}>
			{model.ghost.title || '(No title)'}
		</div>
	{/if}
</div>

<style>
	.oxc-root {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 360px;
		overflow: hidden;
		color: var(--text-normal);
		font-size: var(--font-ui-small);
	}
	.oxc-body {
		position: relative;
		flex: 1 1 auto;
		min-height: 0;
	}
	.oxc-daypop-head {
		font-weight: var(--font-semibold);
		margin-bottom: var(--size-4-2);
	}
	.oxc-ghost {
		position: absolute;
		z-index: 40;
		max-width: 220px;
		padding: 2px 8px;
		border-radius: var(--radius-s);
		background: var(--oxc-color);
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-medium);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		pointer-events: none;
		box-shadow: var(--shadow-s);
		opacity: 0.9;
	}
</style>
