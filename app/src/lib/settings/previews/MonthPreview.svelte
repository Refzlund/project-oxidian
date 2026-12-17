<!--
	The Month widget's body (MonthWidget.kt, MonthGrid.kt): the month's name, the weekday letters and this
	month's days, today ringed. Deadlines, when shown: One at a time tints the selected deadline's days and puts
	a small flag on each due day; Lanes draws a thin line per deadline under the dates, ending on its due day.
-->
<script lang="ts">
	import type { DeadlineOptions } from '#lib/native/contract.ts'
	import { monthGrid, monthName, WEEKDAY_LETTERS } from './sample.ts'

	/** What the Month preview follows. */
	interface Props {
		/** `show` and `monthStyle`. */
		deadlines: DeadlineOptions
		/** The preview's today: its month is drawn. */
		today: Date
	}

	let { deadlines, today }: Props = $props()

	const weeks = $derived(monthGrid(today, deadlines))
</script>

<div class="header">{monthName(today)}</div>
<div class="grid">
	{#each WEEKDAY_LETTERS as letter, index (index)}
		<span class="weekday">{letter}</span>
	{/each}
	{#each weeks as week, w (w)}
		{#each week as cell, d (d)}
			<div class="cell">
				{#if cell.date !== null}
					<span
						class="date"
						class:today={cell.today}
						class:sunday={cell.sunday}
						style:background-color={cell.tintColor && !cell.today ? `color-mix(in srgb, ${cell.tintColor} ${Math.round(cell.tint * 100)}%, transparent)` : null}
					>
						{cell.date}
						{#if cell.flags.length > 0}
							<span class="flags">
								{#each cell.flags as color, f (f)}<span class="flag" style:background-color={color}></span>{/each}
							</span>
						{/if}
					</span>
					{#each cell.lanes as lane (lane.row)}
						<span
							class="lane"
							class:start={lane.start}
							class:end={lane.end}
							style:top="{17 + lane.row * 3}px"
							style:background-color={lane.color}
						></span>
					{/each}
				{/if}
			</div>
		{/each}
	{/each}
</div>

<style>
	.header {
		padding-bottom: 2px;
		font-size: 13px;
		font-weight: 700;
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		row-gap: 1px;
		font-size: 9px;
		text-align: center;
	}

	.weekday {
		color: #a4a4a8;
		font-size: 8px;
	}

	/* Room under the date for up to three lanes (`MAX_LANES`). */
	.cell {
		position: relative;
		height: 24px;
	}

	.date {
		position: relative;
		display: inline-grid;
		place-items: center;
		width: 16px;
		height: 16px;
		border-radius: 50%;
	}

	/* `WidgetColors.sunday`. */
	.sunday {
		color: #ff6b6b;
	}

	/* `WidgetColors.todayFill` and `todayText`. */
	.today {
		background: #f2f2f2;
		color: #111111;
		font-weight: 700;
		text-shadow: none;
	}

	.flags {
		position: absolute;
		top: -1px;
		right: -3px;
		display: flex;
		gap: 1px;
	}

	.flag {
		width: 4px;
		height: 4px;
		border-radius: 50%;
	}

	/* A lane runs edge to edge through a day, rounded only where it starts and ends. */
	.lane {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
	}

	.lane.start {
		left: 20%;
		border-top-left-radius: 1px;
		border-bottom-left-radius: 1px;
	}

	.lane.end {
		right: 20%;
		border-top-right-radius: 1px;
		border-bottom-right-radius: 1px;
	}
</style>
