<!--
	One timed event as the Schedule and Day widgets list it (`MarkRow` in AgendaWidget.kt): its colour bar,
	the bold start time, the title.
-->
<script lang="ts">
	import type { SampleEvent } from './sample.ts'

	/** The line's event. */
	interface Props {
		event: SampleEvent
	}

	let { event }: Props = $props()
</script>

<div class="event">
	<span class="bar" style:background-color={event.color}></span>
	<span class="time">{event.time}</span>
	<span class="title">{event.title}</span>
</div>

<style>
	.event {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 2px 0;
	}

	.bar {
		flex: none;
		width: 3px;
		height: 14px;
		border-radius: 2px;
	}

	.time {
		font-weight: 700;
	}

	.title {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
</style>
