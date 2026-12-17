<!--
	The Day widget's body, as the approved design draws it: the day's heading and today's timed events with
	their colour bars. (The real widget lays them out on an hour grid; a list reads the same at this size.)
-->
<script lang="ts">
	import EventLine from './EventLine.svelte'
	import { SAMPLE_EVENTS, shortDayHeading } from './sample.ts'

	/** What the Day preview shows. */
	interface Props {
		/** The preview's today. */
		today: Date
	}

	let { today }: Props = $props()

	const events = SAMPLE_EVENTS.filter((e) => e.dayOffset === 0)
</script>

<div class="header">{shortDayHeading(today)}</div>
{#each events as event (event.title)}
	<EventLine {event} />
{/each}

<style>
	.header {
		padding-bottom: 4px;
		font-size: 16px;
		font-weight: 700;
	}
</style>
