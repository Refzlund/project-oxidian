<!--
	Deadlines as one row of rings (`DeadlineRingTile` in DeadlineKit.kt): each ring's arc filled in its accent
	colour with the countdown inside (an overdue one "2d!" on the red pill), the name under it with its dot.
-->
<script lang="ts">
	import type { ShownDeadline } from './sample.ts'

	/** The row's deadlines. */
	interface Props {
		deadlines: ShownDeadline[]
	}

	let { deadlines }: Props = $props()
</script>

<div class="rings">
	{#each deadlines as deadline (deadline.title)}
		<div class="tile">
			<div class="ring">
				<svg viewBox="0 0 40 40" width="40" height="40">
					<circle class="track" cx="20" cy="20" r="16" />
					<!-- `pathLength` 100 makes the dash the fill in percent; the arc starts at the top. -->
					<circle
						class="arc"
						cx="20"
						cy="20"
						r="16"
						pathLength="100"
						stroke={deadline.accent}
						stroke-dasharray="{deadline.fill * 100} 100"
						transform="rotate(-90 20 20)"
					/>
				</svg>
				{#if deadline.overdue}
					<span class="inside pill">{deadline.ringText}</span>
				{:else}
					<span class="inside" style:color={deadline.accent}>{deadline.ringText}</span>
				{/if}
			</div>
			<div class="name">
				<span class="dot" style:background-color={deadline.identity}></span>
				<span class="title">{deadline.title}</span>
			</div>
		</div>
	{/each}
</div>

<style>
	.rings {
		display: flex;
		gap: 6px;
		padding: 3px 0;
	}

	.tile {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
	}

	.ring {
		position: relative;
		width: 40px;
		height: 40px;
	}

	.track,
	.arc {
		fill: none;
		stroke-width: 4;
	}

	/* `TRACK` in DeadlineKit.kt: white at 15%. */
	.track {
		stroke: rgb(255 255 255 / 0.15);
	}

	.arc {
		stroke-linecap: round;
	}

	.inside {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		font-size: 10px;
		font-weight: 700;
	}

	/* The overdue pill inside the ring, `LATE_PILL` (#e5364b) in DeadlineLayout.kt. */
	.inside.pill {
		inset: 13px 6px;
		border-radius: 7px;
		background: #e5364b;
		color: #ffffff;
		font-size: 9px;
		text-shadow: none;
	}

	.name {
		display: flex;
		align-items: center;
		gap: 3px;
		max-width: 100%;
		font-size: 10px;
	}

	.dot {
		flex: none;
		width: 5px;
		height: 5px;
		border-radius: 50%;
	}

	.title {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
</style>
