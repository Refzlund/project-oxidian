<!--
	One deadline as a bar row (`DeadlineBarRow` in DeadlineKit.kt): its dot in the note's own colour, the name,
	the countdown in its accent colour (or the red "2d late" pill), and the thin bar filled from the left.
-->
<script lang="ts">
	import Countdown from './Countdown.svelte'
	import type { ShownDeadline } from './sample.ts'

	/** One bar row's deadline. */
	interface Props {
		/** The deadline, decided for drawing (`pickDeadlines`). */
		deadline: ShownDeadline
		/** Without the dot in front: the strip's rows have none in the design. */
		dot?: boolean
	}

	let { deadline, dot = true }: Props = $props()
</script>

<div class="row">
	<div class="line">
		{#if dot}<span class="dot" style:background-color={deadline.identity}></span>{/if}
		<span class="title">{deadline.title}</span>
		<Countdown {deadline} />
	</div>
	<!-- The fill is never narrower than the bar is tall, so an empty bar still shows where it starts (`barFillWidth`). -->
	<div class="track"><div class="fill" style:width="max(4px, {deadline.fill * 100}%)" style:background-color={deadline.accent}></div></div>
</div>

<style>
	.row {
		padding: 2px 0 3px;
	}

	.line {
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.dot {
		flex: none;
		width: 6px;
		height: 6px;
		border-radius: 50%;
	}

	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	/* `TRACK` in DeadlineKit.kt: white at 15%. */
	.track {
		height: 3px;
		margin-top: 3px;
		border-radius: 2px;
		background: rgb(255 255 255 / 0.15);
		overflow: hidden;
	}

	.fill {
		height: 100%;
		border-radius: 2px;
	}
</style>
