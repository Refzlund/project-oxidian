<!--
	@component
	The month: ONE continuous vertical scroll of weeks (up = back in time, down = forward), the
	current month first. Only the weeks on screen are rendered (`month-window.ts`). Each day shows
	its events as coloured lines and its handwriting, scaled to fit. Tapping a day selects it;
	tapping the selected day again starts a new event on it.
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import { addDays, parts, weekday, type Day } from '@oxidian/calendar'
	import { byDay, occurrencesIn } from '../calendar/entries'
	import { MONTH_SHORT, WEEKDAY_LETTER } from '../calendar/format'
	import { anchorOf, dominantMonth, indexOfDay, scrollTopOf, visibleWeeks, WEEK_SPAN, weekDay } from '../calendar/month-window'
	import { calendarView } from '../calendar/view-state.svelte'
	import InkView from '../components/InkView.svelte'
	import { app } from '../state.svelte'

	interface Props {
		/** The month pinned at the top (bindable, shown in the top bar). */
		month: { y: number; m: number }
		onselect: (day: Day) => void
		/** A tap on the day already selected. */
		onnew: (day: Day) => void
	}

	let { month = $bindable(), onselect, onnew }: Props = $props()

	const MIN = -WEEK_SPAN
	const MAX = WEEK_SPAN
	/** Weeks expanded at a time, so scrolling one row doesn't re-expand every event. */
	const CHUNK = 6

	let scroller = $state<HTMLDivElement>()
	let viewport = $state(0)
	let scrollTop = $state(0)
	const rowHeight = $derived(Math.max(60, Math.min(132, Math.floor(viewport / 5))))
	// Week 0 is fixed when the view opens: a new month starting at midnight mustn't shift every row.
	const anchor = $derived(anchorOf(untrack(() => app.today), app.prefs.weekStart))
	const range = $derived(visibleWeeks(scrollTop, viewport || 1, rowHeight, 2, MIN, MAX))
	const rows = $derived(Array.from({ length: range.last - range.first + 1 }, (_, i) => range.first + i))
	const headerDays = $derived(Array.from({ length: 7 }, (_, i) => addDays(anchor, i)))

	// Expansion window, in chunks of weeks.
	const chunkFirst = $derived(Math.floor(range.first / CHUNK) * CHUNK)
	const chunkLast = $derived(Math.ceil((range.last + 1) / CHUNK) * CHUNK - 1)
	const from = $derived(weekDay(anchor, chunkFirst))
	const to = $derived(addDays(weekDay(anchor, chunkLast), 6))
	const days = $derived(byDay(occurrencesIn(app.entries, from, to, app.zone), from, to))

	// The month in view, pinned in the top bar.
	$effect(() => {
		const onScreen = Math.max(1, Math.round(viewport / rowHeight))
		const first = MIN + Math.floor((scrollTop + rowHeight * 0.3) / rowHeight)
		const next = dominantMonth(anchor, first, onScreen)
		if (next.y !== month.y || next.m !== month.m) month = next
	})

	// Jump to the selected day (or this month) on open and when asked (today button, launch).
	let lastJump = -1
	$effect(() => {
		const jump = calendarView.jump
		if (!scroller || !viewport || jump === lastJump) return
		lastJump = jump
		const target = calendarView.selected ? Math.max(MIN, indexOfDay(anchor, calendarView.selected) - 1) : 0
		const top = scrollTopOf(target, rowHeight, MIN)
		scroller.scrollTop = top
		scrollTop = top
	})

	// Keep the same week at the top when the rows change height (keyboard, rotation): the pixel
	// offset alone would land months away.
	let lastRow = 0
	$effect(() => {
		const row = rowHeight
		if (!scroller) return
		if (lastRow && row !== lastRow) {
			const top = untrack(() => scrollTop)
			const index = Math.floor(top / lastRow)
			const next = index * row + ((top % lastRow) / lastRow) * row
			scroller.scrollTop = next
			scrollTop = next
		}
		lastRow = row
	})

	let frame = 0
	function onScroll() {
		cancelAnimationFrame(frame)
		frame = requestAnimationFrame(() => (scrollTop = scroller?.scrollTop ?? 0))
	}

	const isWeekend = (day: Day) => weekday(day) === 7
	const lineLimit = $derived(rowHeight >= 100 ? 4 : 3)
</script>

<div class="month">
	<div class="weekdays" aria-hidden="true">
		{#each headerDays as day (day)}
			<span class:sunday={isWeekend(day)}>{WEEKDAY_LETTER[weekday(day) - 1]}</span>
		{/each}
	</div>
	<div class="scroller" bind:this={scroller} bind:clientHeight={viewport} onscroll={onScroll}>
		<div class="track" style:height="{(MAX - MIN + 1) * rowHeight}px">
			{#each rows as index (index)}
				{@const start = weekDay(anchor, index)}
				<div class="week" style:top="{(index - MIN) * rowHeight}px" style:height="{rowHeight}px">
					{#each { length: 7 } as _, i (i)}
						{@const day = addDays(start, i)}
						{@const list = days.get(day) ?? []}
						{@const ink = app.ink.get(day)}
						{@const p = parts(day)}
						{@const tint = list.find((x) => x.occ.allDay)?.entry.color}
						<button
							type="button"
							class="day"
							class:other={p.m !== month.m || p.y !== month.y}
							class:selected={day === calendarView.selected}
							class:today={day === app.today}
							style:--tint={tint ?? 'transparent'}
							aria-label="{day}{list.length ? `, ${list.length} event${list.length === 1 ? '' : 's'}` : ''}{ink ? ', handwriting' : ''}"
							aria-pressed={day === calendarView.selected}
							onclick={() => (day === calendarView.selected ? onnew(day) : onselect(day))}
						>
							<span class="number" class:sunday={isWeekend(day)}>{p.d === 1 && rowHeight >= 80 ? `${p.d} ${MONTH_SHORT[p.m - 1]}` : p.d}</span>
							{#if ink}
								<span class="ink">
									{#each ink as one (one.entry.item.fileId)}<InkView ink={one.ink} />{/each}
								</span>
							{/if}
							<span class="lines">
								{#each list.slice(0, lineLimit) as item (item.entry.item.fileId + item.occ.original)}
									<span class="line" style:background={item.entry.color}><span class="label">{item.entry.event.title || '(No title)'}</span></span>
								{/each}
								{#if list.length > lineLimit}<span class="more">+{list.length - lineLimit}</span>{/if}
							</span>
						</button>
					{/each}
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	.month {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}
	.weekdays {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		padding: 4px 6px;
		font-size: 13px;
		font-weight: 700;
		text-align: center;
		color: var(--muted);
	}
	.sunday {
		color: var(--sunday);
	}
	.scroller {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: none;
		contain: strict;
	}
	.track {
		position: relative;
	}
	.week {
		position: absolute;
		left: 0;
		right: 0;
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		gap: 4px;
		padding: 2px 6px;
	}
	.day {
		position: relative;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: 4px 2px;
		border: 1.5px solid transparent;
		border-radius: 12px;
		background: color-mix(in srgb, var(--tint) 22%, var(--surface));
		overflow: hidden;
		cursor: pointer;
		container-type: inline-size;
	}
	.day.other {
		opacity: 0.45;
	}
	.day.selected {
		border-color: var(--muted);
	}
	.number {
		position: relative;
		z-index: 1;
		min-width: 26px;
		padding: 1px 5px;
		border-radius: 8px;
		font-weight: 700;
		font-size: 15px;
		line-height: 22px;
		white-space: nowrap;
	}
	.today .number {
		background: var(--on-bg);
		color: var(--bg);
	}
	.lines {
		position: relative;
		z-index: 1;
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 3px;
		padding: 0 3px;
	}
	.line {
		height: 4px;
		border-radius: 2px;
		overflow: hidden;
	}
	.label {
		display: none;
	}
	.more {
		font-size: 11px;
		line-height: 1;
		color: var(--muted);
		text-align: center;
	}
	.ink {
		position: absolute;
		inset: 28px 3px 3px;
		display: grid;
	}
	.ink > :global(*) {
		grid-area: 1 / 1;
	}
	/* Wide days (tablets, landscape) show titles in the bars. */
	@container (min-width: 84px) {
		.line {
			height: auto;
			padding: 1px 4px;
			border-radius: 4px;
		}
		.label {
			display: block;
			font-size: 11px;
			line-height: 14px;
			color: #fff;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
			text-align: left;
		}
	}
</style>
