<!--
	@component
	The month: ONE continuous vertical scroll of weeks (up = back in time, down = forward), the
	current month first. Only the weeks on screen are rendered (`month-window.ts`). Each day shows
	its events as coloured lines and its handwriting, scaled to fit, and a ⚑ when a deadline is due
	on it (in the most pressing one's colour). Tapping a day selects it; tapping the selected day
	again starts a new event on it.

	→ Long-press an event's line, then drag: it moves to the day it's dropped on, keeping its times
	  (the line nearest the finger is taken; the ghost names it). Like the week view's drag (450 ms),
	  so scrolling never moves anything; a repeating event asks which repetitions (the page's scope sheet).
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import { addDays, daysBetween, parts, weekday, type Day, type NewTimes } from '@oxidian/calendar'
	import { deadlineOfPlaced, mostUrgent } from '../calendar/deadlines'
	import { byDay, occurrencesIn, type Placed } from '../calendar/entries'
	import { shiftedByDays } from '../calendar/moves'
	import { MONTH_SHORT, WEEKDAY_LETTER } from '../calendar/format'
	import { canChange } from '../calendar/views'
	import { anchorOf, dominantMonth, indexOfDay, scrollTopOf, visibleWeeks, WEEK_SPAN, weekDay, weekNumberOf } from '../calendar/month-window'
	import { calendarView } from '../calendar/view-state.svelte'
	import InkView from '../components/InkView.svelte'
	import { app } from '../state.svelte'

	interface Props {
		/** The month pinned at the top (bindable, shown in the top bar). */
		month: { y: number; m: number }
		onselect: (day: Day) => void
		/** A tap on the day already selected. */
		onnew: (day: Day) => void
		/** A dragged event was dropped on another day: its new times (same times of day, other days). */
		onmove: (placed: Placed, to: NewTimes) => void
	}

	let { month = $bindable(), onselect, onnew, onmove }: Props = $props()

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
	// The shown calendar view's "Show week numbers"; in folder mode the desktop's default, on.
	const weekNumbers = $derived(app.calendar?.shown?.weekNumbers ?? true)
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
	const keyOf = (p: Placed) => p.entry.item.fileId + p.occ.original

	/*
		──────────────────────────────
		   Long-press and drag
		──────────────────────────────
		The day cells stay buttons (tap: select, tap again: new event); a press held still for
		LONG_PRESS_MS picks up the event line nearest the finger instead.
	*/

	const LONG_PRESS_MS = 450
	const SLOP = 8

	/** The press under way. */
	interface Press {
		pointerId: number
		x: number
		y: number
		/** The day pressed (where the grabbed part of the event is). */
		day: Day
		/** 'press' until it moves (a scroll) or the long press picks an event up ('drag'). */
		mode: 'press' | 'drag' | 'scroll'
		timer: ReturnType<typeof setTimeout> | undefined
		placed: Placed | null
	}

	let press: Press | null = null
	/** The event being dragged, where the finger is, and the day under it. */
	let ghost = $state<{ key: string; title: string; color: string; x: number; y: number; target: Day | null } | null>(null)
	/** Set when a press ends in a drag (or a long press), so the click that follows doesn't select the day. */
	let swallowClick = false

	/** The day cell under a point, or null outside the grid. */
	function dayAt(x: number, y: number): Day | null {
		const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-day]')
		return (cell?.dataset.day as Day | undefined) ?? null
	}

	/** The occurrence whose line is nearest a point in a day cell (by height), or null when the cell shows none. */
	function lineNearest(cell: HTMLElement, y: number, list: readonly Placed[]): Placed | null {
		let best: { key: string; distance: number } | null = null
		for (const line of cell.querySelectorAll<HTMLElement>('[data-key]')) {
			const rect = line.getBoundingClientRect()
			const distance = Math.abs(rect.top + rect.height / 2 - y)
			if (!best || distance < best.distance) best = { key: line.dataset.key!, distance }
		}
		return best ? (list.find((p) => keyOf(p) === best.key) ?? null) : null
	}

	function down(e: PointerEvent) {
		if (press) return
		// A drag's pointer is captured by the scroller, so its click may land there and never reach `tap`.
		swallowClick = false
		const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-day]')
		if (!cell) return
		const day = cell.dataset.day as Day
		const started: Press = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, day, mode: 'press', timer: undefined, placed: null }
		press = started
		started.timer = setTimeout(() => {
			if (press !== started || started.mode !== 'press') return
			const placed = lineNearest(cell, started.y, days.get(day) ?? [])
			// An entry only its calendar view repeats (a birthday) can't be moved: it stays a press.
			if (!placed || !canChange(placed.entry)) return
			started.mode = 'drag'
			started.placed = placed
			swallowClick = true
			navigator.vibrate?.(12)
			scroller?.setPointerCapture(started.pointerId)
			ghost = { key: keyOf(placed), title: placed.entry.label || '(No title)', color: placed.entry.color, x: started.x, y: started.y, target: day }
		}, LONG_PRESS_MS)
	}

	function move(e: PointerEvent) {
		const p = press
		if (!p || e.pointerId !== p.pointerId) return
		if (p.mode === 'press' && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) {
			clearTimeout(p.timer)
			p.mode = 'scroll'
			return
		}
		if (p.mode === 'drag' && ghost) ghost = { ...ghost, x: e.clientX, y: e.clientY, target: dayAt(e.clientX, e.clientY) }
	}

	function up(e: PointerEvent) {
		const p = press
		if (!p || e.pointerId !== p.pointerId) return
		clearTimeout(p.timer)
		press = null
		const target = ghost?.target ?? null
		ghost = null
		if (p.mode !== 'drag' || !p.placed || !target || target === p.day) return
		// The whole occurrence moves by the days between the day grabbed and the day dropped on.
		onmove(p.placed, shiftedByDays(p.placed.occ, daysBetween(p.day, target)))
	}

	function cancel(e: PointerEvent) {
		if (!press || e.pointerId !== press.pointerId) return
		clearTimeout(press.timer)
		press = null
		ghost = null
	}

	function tap(day: Day) {
		if (swallowClick) {
			swallowClick = false
			return
		}
		if (day === calendarView.selected) onnew(day)
		else onselect(day)
	}

	// While dragging, the weeks must not scroll under the finger.
	$effect(() => {
		if (!scroller) return
		const stop = (e: TouchEvent) => {
			if (press?.mode === 'drag') e.preventDefault()
		}
		scroller.addEventListener('touchmove', stop, { passive: false })
		return () => scroller?.removeEventListener('touchmove', stop)
	})
</script>

<div class="month" class:numbered={weekNumbers}>
	<div class="weekdays" aria-hidden="true">
		{#if weekNumbers}<span></span>{/if}
		{#each headerDays as day (day)}
			<span class:sunday={isWeekend(day)}>{WEEKDAY_LETTER[weekday(day) - 1]}</span>
		{/each}
	</div>
	<!-- svelte-ignore a11y_no_static_element_interactions (the day buttons inside are the controls; this only follows a long press) -->
	<div class="scroller" bind:this={scroller} bind:clientHeight={viewport} onscroll={onScroll} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={cancel}>
		<div class="track" style:height="{(MAX - MIN + 1) * rowHeight}px">
			{#each rows as index (index)}
				{@const start = weekDay(anchor, index)}
				<div class="week" style:top="{(index - MIN) * rowHeight}px" style:height="{rowHeight}px">
					{#if weekNumbers}<span class="week-number" aria-label="Week {weekNumberOf(start)}">{weekNumberOf(start)}</span>{/if}
					{#each { length: 7 } as _, i (i)}
						{@const day = addDays(start, i)}
						{@const list = days.get(day) ?? []}
						{@const ink = app.ink.get(day)}
						{@const p = parts(day)}
						{@const tint = list.find((x) => x.occ.allDay)?.entry.color}
						{@const due = mostUrgent(list.map((x) => deadlineOfPlaced(app.deadlines, x)).filter((d) => d !== null))}
						<button
							type="button"
							class="day"
							class:other={p.m !== month.m || p.y !== month.y}
							class:selected={day === calendarView.selected}
							class:today={day === app.today}
							class:target={ghost?.target === day}
							style:--tint={tint ?? 'transparent'}
							data-day={day}
							aria-label="{day}{list.length ? `, ${list.length} event${list.length === 1 ? '' : 's'}` : ''}{due ? `, deadline ${due.countdown}` : ''}{ink ? ', handwriting' : ''}"
							aria-pressed={day === calendarView.selected}
							onclick={() => tap(day)}
						>
							<span class="number" class:sunday={isWeekend(day)}>{p.d === 1 && rowHeight >= 80 ? `${p.d} ${MONTH_SHORT[p.m - 1]}` : p.d}</span>
							{#if due}<span class="flag" class:late={due.stage === 'overdue'} style:--stage={due.color ?? 'var(--muted)'} aria-hidden="true">⚑</span>{/if}
							{#if ink}
								<span class="ink">
									{#each ink as one (one.entry.item.fileId)}<InkView ink={one.ink} />{/each}
								</span>
							{/if}
							<span class="lines">
								{#each list.slice(0, lineLimit) as item (keyOf(item))}
									{@const dl = deadlineOfPlaced(app.deadlines, item)}
									<span class="line" class:dragging={ghost?.key === keyOf(item)} data-key={keyOf(item)} style:background={item.entry.color}>
										<span class="label">{dl ? '⚑ ' : ''}{item.entry.label || '(No title)'}{dl ? ` · ${dl.countdown}` : ''}</span>
									</span>
								{/each}
								{#if list.length > lineLimit}<span class="more">+{list.length - lineLimit}</span>{/if}
							</span>
						</button>
					{/each}
				</div>
			{/each}
		</div>
	</div>
	{#if ghost}
		<div class="ghost" style:left="{ghost.x}px" style:top="{ghost.y}px" style:--color={ghost.color} aria-hidden="true">{ghost.title}</div>
	{/if}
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
	/* A narrow column of week numbers before Monday (or Sunday), faint like the desktop's. */
	.numbered .weekdays,
	.numbered .week {
		grid-template-columns: 16px repeat(7, 1fr);
	}
	.week-number {
		padding-top: 7px;
		font-size: 10px;
		font-weight: 600;
		text-align: center;
		color: var(--muted);
		opacity: 0.8;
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
	/* A long press is a drag here, never the WebView's text selection or callout. */
	.day {
		-webkit-touch-callout: none;
		user-select: none;
	}
	.day.target {
		border-color: var(--primary);
		border-style: dashed;
	}
	.flag {
		position: absolute;
		top: 3px;
		right: 5px;
		z-index: 1;
		font-size: 12px;
		line-height: 1;
		color: var(--stage);
	}
	/* Overdue: the solid red pill, as everywhere a late deadline shows. */
	.flag.late {
		padding: 1px 3px;
		border-radius: 5px;
		background: #ff4d5e;
		color: #ffffff;
	}
	.line.dragging {
		opacity: 0.35;
	}
	.ghost {
		position: fixed;
		z-index: 30;
		max-width: 50vw;
		padding: 4px 10px;
		border-radius: 8px;
		background: var(--color);
		color: #fff;
		font-size: 14px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transform: translate(-50%, calc(-100% - 16px));
		box-shadow: var(--shadow);
		pointer-events: none;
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
