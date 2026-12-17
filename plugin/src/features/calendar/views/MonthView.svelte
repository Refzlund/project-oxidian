<!--
	The month view: one continuous scroll of weeks (see virtual-weeks.ts), the current month in view
	first, the month in view named in the toolbar. On a narrow screen the grid is shorter and the
	selected day's events are listed below it, as in Samsung's calendar.
-->
<script lang="ts">
	import { addDays, daysBetween, dayOf, parts, WEEKDAYS, type Day } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import DayList from './DayList.svelte'
	import { longDate, monthTitle } from './format'
	import { icon } from './icon'
	import type { CalendarModel } from './model.svelte'
	import MonthRow from './MonthRow.svelte'
	import { byDay } from './occurrences'
	import { weekWheel, type WeekWheel } from './week-wheel'
	import { monthInView, reanchorBy, rowAtTop, rowWindow, scrollTopFor, SPAN, totalHeight } from './virtual-weeks'
	import { daysFrom, weekdayOrder, weekStartOf } from './weeks'

	interface Props {
		model: CalendarModel
		origin: () => Element | undefined
	}

	let { model, origin }: Props = $props()

	let scroller: HTMLDivElement | undefined = $state()
	let viewport = $state(0)
	let scrollTop = $state(0)
	/** The wheel moves a week per notch, gliding (week-wheel.ts). */
	let wheel: WeekWheel | null = null
	$effect(() => {
		if (!scroller) return
		const w = weekWheel(scroller, () => rowHeight)
		wheel = w
		return () => {
			w.destroy()
			wheel = null
		}
	})
	/** Row 0's first day. Rows are counted in weeks from it. */
	/** The day it opens on: today, or the day the previous layout was on. */
	const opening = untrack(() => model.startDay())
	let anchor = $state<Day>(untrack(() => weekStartOf(opening, model.options.weekStart)))
	let selected = $state<Day | null>(null)

	const weekStart = $derived(model.options.weekStart)
	const rowHeight = $derived(model.narrow ? Math.max(52, Math.floor((viewport || 360) / 6)) : Math.max(92, Math.floor((viewport || 600) / 5)))
	const rowRange = $derived(rowWindow(scrollTop, viewport || 600, rowHeight, 1))
	const rows = $derived(Array.from({ length: rowRange.last - rowRange.first + 1 }, (_, i) => rowRange.first + i).map((index) => ({ index, start: addDays(anchor, index * 7) })))
	/** The rows mostly on screen, for the month name. */
	const onScreen = $derived.by(() => {
		const first = Math.round(scrollTop / rowHeight) - SPAN
		const count = Math.max(1, Math.floor((viewport || rowHeight) / rowHeight))
		return Array.from({ length: count }, (_, i) => addDays(anchor, (first + i) * 7))
	})
	const month = $derived(monthInView(onScreen, (s) => daysFrom(s, 7)))
	const headers = $derived(weekdayOrder(weekStart).map((w) => WEEKDAYS[w - 1].slice(0, 3).toUpperCase()))

	/** The selected day's events, for the narrow list. */
	const selectedItems = $derived(selected ? (byDay(model.between(selected, selected), selected, selected).get(selected) ?? []) : [])

	/** The scroll position the last scroll event saw, in rows, to keep the same week on top through a resize. */
	let lastTopRows = 0

	/** Scrolls so the week holding the 1st of `day`'s month is at the top. */
	function goToMonth(day: Day) {
		const target = weekStartOf(dayOf(parts(day).y, parts(day).m, 1), weekStart)
		let index = daysBetween(anchor, target) / 7
		// Far outside the scroll range: start the range there instead.
		if (Math.abs(index) > SPAN / 2) {
			anchor = target
			index = 0
		}
		const top = scrollTopFor(index, rowHeight)
		wheel?.stop()
		if (scroller) scroller.scrollTop = top
		scrollTop = top
		lastTopRows = top / rowHeight
	}

	/** Moves the month in view by `months`. */
	function stepMonth(months: number) {
		const { y, m } = parts(`${month}-01`)
		const index = y * 12 + (m - 1) + months
		goToMonth(dayOf(Math.floor(index / 12), (index % 12) + 1, 1))
	}

	function onscroll() {
		if (!scroller) return
		const t = rowAtTop(scroller.scrollTop, rowHeight)
		const shift = reanchorBy(t.index)
		if (shift) {
			// Near an end of the range: move the anchor and the scroll position by the same rows.
			anchor = addDays(anchor, shift * 7)
			scroller.scrollTop -= shift * rowHeight
			wheel?.shift(shift * rowHeight)
		}
		scrollTop = scroller.scrollTop
		lastTopRows = scrollTop / rowHeight
	}

	// The toolbar's buttons and title belong to this view while it is on screen.
	$effect(() => {
		model.nav = {
			previous: () => stepMonth(-1),
			next: () => stepMonth(1),
			today: () => {
				goToMonth(model.today)
				if (model.narrow) selected = model.today
			},
			jump: (day) => {
				goToMonth(day)
				if (model.narrow) selected = day
			}
		}
		model.focusDay = () => selected ?? (model.today.startsWith(month) ? model.today : `${month}-01`)
	})
	$effect(() => {
		model.title = month ? monthTitle(`${month}-01`) : ''
		model.badge = ''
	})

	// First show: the opening month at the top, once the scroller has a size.
	let placed = false
	$effect(() => {
		if (placed || !scroller || !viewport) return
		placed = true
		goToMonth(opening)
		if (model.narrow) selected = opening
	})

	// A new row height (the pane resized) keeps the same week at the top.
	$effect(() => {
		const height = rowHeight
		if (!scroller || !placed) return
		const top = lastTopRows * height
		wheel?.stop()
		scroller.scrollTop = top
		scrollTop = top
	})

	// A new first day of the week re-aligns the rows on the month in view.
	let shownWeekStart = untrack(() => model.options.weekStart)
	$effect(() => {
		if (weekStart === shownWeekStart) return
		shownWeekStart = weekStart
		const keep = month
		anchor = weekStartOf(anchor, weekStart)
		if (keep) goToMonth(`${keep}-01`)
	})
</script>

<div class="oxc-month" class:is-narrow={model.narrow}>
	<div class="oxc-month-head">
		{#if model.options.weekNumbers}<div class="oxc-month-head-week"></div>{/if}
		{#each headers as name (name)}
			<div class="oxc-month-head-day">{model.narrow ? name.slice(0, 1) : name}</div>
		{/each}
	</div>
	<div class="oxc-month-scroll" bind:this={scroller} bind:clientHeight={viewport} {onscroll}>
		<div class="oxc-month-range" style:height="{totalHeight(rowHeight)}px">
			{#each rows as row (row.start)}
				<MonthRow
					{model}
					start={row.start}
					y={scrollTopFor(row.index, rowHeight)}
					height={rowHeight}
					{month}
					{selected}
					onselect={(day) => (selected = day)}
					{origin}
				/>
			{/each}
		</div>
	</div>
	{#if model.narrow && selected}
		{@const day = selected}
		<div class="oxc-month-list">
			<div class="oxc-month-list-head">
				<span class="oxc-month-list-day">{longDate(day)}</span>
				<button class="clickable-icon" aria-label="New event on this day" onclick={() => model.newEvent({ start: day, startMinutes: null })} {@attach icon('lucide-plus')}></button>
			</div>
			<DayList {model} {day} items={selectedItems} {origin} />
		</div>
	{/if}
</div>

<style>
	.oxc-month {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}
	.oxc-month-head {
		display: flex;
		flex: none;
		border-bottom: 1px solid var(--background-modifier-border);
	}
	.oxc-month-head-week {
		flex: none;
		width: 28px;
	}
	.is-narrow .oxc-month-head-week {
		width: 20px;
	}
	.oxc-month-head-day {
		flex: 1;
		min-width: 0;
		padding: var(--size-4-1) 0;
		text-align: center;
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-medium);
		color: var(--text-muted);
	}
	.oxc-month-scroll {
		position: relative;
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		overscroll-behavior: contain;
	}
	.is-narrow .oxc-month-scroll {
		flex: 0 0 auto;
		height: min(60%, 420px);
	}
	.oxc-month-range {
		position: relative;
	}
	.oxc-month-list {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: var(--size-4-2) var(--size-4-3);
		border-top: 1px solid var(--background-modifier-border);
	}
	.oxc-month-list-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--size-4-1);
	}
	.oxc-month-list-day {
		font-weight: var(--font-semibold);
	}
</style>
