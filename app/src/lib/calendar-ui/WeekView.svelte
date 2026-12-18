<!--
	@component
	The week and day view: 1, 3, 5 or 7 days of hours, with all-day events (and handwriting) in a
	row on top, overlapping events side by side (`time-grid.ts`), the red now-line, and a deadline's
	countdown on the repetition that's due.

	Touch:
	→ tap an empty hour: a new event there (15-minute steps); long-press one, then drag: a new event
	  over the hours dragged across (as the desktop's drag on empty hours);
	→ tap an event: open it;
	→ long-press an event, then drag: move it (also to another day); long-press its bottom edge,
	  then drag: change when it ends. 15-minute steps. Scrolling never moves an event by accident.
	→ swipe sideways: the next or previous days.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { untrack } from 'svelte'
	import { addDays, addMinutes, daysBetween, weekday, type Day, type NewTimes } from '@oxidian/calendar'
	import { deadlineOfPlaced } from '../calendar/deadlines'
	import { byDay, occurrencesIn, type Placed } from '../calendar/entries'
	import { draggedRange } from '../calendar/moves'
	import { canChange } from '../calendar/views'
	import { hourText, timeText, WEEKDAY_SHORT } from '../calendar/format'
	import { allDayRow, layoutDay, type Block } from '../calendar/time-grid'
	import InkView from '../components/InkView.svelte'
	import { app } from '../state.svelte'
	import DeadlineTag from './DeadlineTag.svelte'

	interface Props {
		from: Day
		span: number
		/** A tap on empty hours (an hour there), or hours dragged over after a long press (`length` minutes). */
		onnew: (day: Day, minutes: number, length?: number) => void
		/** A dragged event was dropped: its new times in the phone's clock. */
		onmove: (placed: Placed, to: NewTimes) => void
		/** A sideways swipe: move by this many days. */
		onshift: (days: number) => void
	}

	let { from, span, onnew, onmove, onshift }: Props = $props()

	const HOUR = 56
	const PPM = HOUR / 60
	const LONG_PRESS_MS = 450
	const SLOP = 8

	const days = $derived(Array.from({ length: span }, (_, i) => addDays(from, i)))
	const to = $derived(addDays(from, span - 1))
	const placed = $derived(occurrencesIn(app.entries, from, to, app.zone))
	const perDay = $derived(byDay(placed, from, to))
	const blocks = $derived(new Map(days.map((d) => [d, layoutDay(perDay.get(d) ?? [], d)])))
	const allDay = $derived(new Map(days.map((d) => [d, allDayRow(perDay.get(d) ?? [], d)])))
	const hasAllDayRow = $derived(days.some((d) => (allDay.get(d)?.length ?? 0) > 0 || app.ink.has(d)))

	let body = $state<HTMLDivElement>()
	let columns = $state<HTMLDivElement>()

	// Start the scroll near now (or at the calendar view's first hour, 07:00 without one), once: later ticks of
	// the clock must not move it.
	$effect(() => {
		if (!body) return
		const at = untrack(() => (days.includes(app.today) ? app.nowMinutes - 90 : (app.calendar?.shown?.firstHour ?? 7) * 60))
		body.scrollTop = Math.max(0, at) * PPM
	})

	/*
		──────────────────────────────
		   Tap, long-press and drag
		──────────────────────────────
	*/

	/** The gesture under way. */
	interface Gesture {
		pointerId: number
		x: number
		y: number
		/** The day column it started in. */
		dayIndex: number
		block: Block | null
		/** 'press' until it moves or the long press fires ('create' on empty hours). */
		mode: 'press' | 'move' | 'resize' | 'create' | 'scroll'
		/** On empty hours: the minute pressed (where a drag-to-create range starts). */
		pressed: number
		timer: ReturnType<typeof setTimeout> | undefined
	}

	let gesture: Gesture | null = null
	/** The dragged block's preview position. */
	let ghost = $state<{ key: string; dayIndex: number; top: number; bottom: number; color: string; title: string } | null>(null)

	const keyOf = (b: Block) => b.placed.entry.item.fileId + b.placed.occ.original

	function columnAt(clientX: number): number {
		const rect = columns!.getBoundingClientRect()
		return Math.max(0, Math.min(span - 1, Math.floor(((clientX - rect.left) / rect.width) * span)))
	}

	function minutesAt(clientY: number): number {
		const rect = columns!.getBoundingClientRect()
		return (clientY - rect.top) / PPM
	}

	function down(e: PointerEvent) {
		if (gesture || !columns) return
		const target = (e.target as HTMLElement).closest<HTMLElement>('[data-block]')
		const dayIndex = columnAt(e.clientX)
		const block = target ? (blocks.get(days[dayIndex])?.find((b) => keyOf(b) === target.dataset.block) ?? null) : null
		const pressed = Math.max(0, Math.min(1440, minutesAt(e.clientY)))
		gesture = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, dayIndex, block, mode: 'press', timer: undefined, pressed }
		if (!block) {
			const started = gesture
			started.timer = setTimeout(() => {
				if (gesture !== started || started.mode !== 'press') return
				started.mode = 'create'
				navigator.vibrate?.(12)
				columns?.setPointerCapture(started.pointerId)
				const range = draggedRange(pressed, pressed)
				ghost = { key: 'new', dayIndex, top: range.start, bottom: range.end, color: 'var(--primary)', title: 'New event' }
			}, LONG_PRESS_MS)
		}
		// An entry only its calendar view repeats (a birthday) can't be moved or resized: a press only opens it.
		if (block && canChange(block.placed.entry)) {
			const nearBottom = (target!.getBoundingClientRect().bottom - e.clientY) < 16 && !block.continuesAfter
			const started = gesture
			started.timer = setTimeout(() => {
				if (gesture !== started || started.mode !== 'press') return
				started.mode = nearBottom ? 'resize' : 'move'
				navigator.vibrate?.(12)
				columns?.setPointerCapture(started.pointerId)
				ghost = { key: keyOf(block), dayIndex, top: block.top, bottom: block.bottom, color: block.placed.entry.color, title: block.placed.entry.label }
			}, LONG_PRESS_MS)
		}
	}

	function move(e: PointerEvent) {
		const g = gesture
		if (!g || e.pointerId !== g.pointerId) return
		const dx = e.clientX - g.x
		const dy = e.clientY - g.y
		if (g.mode === 'press' && Math.hypot(dx, dy) > SLOP) {
			clearTimeout(g.timer)
			g.mode = 'scroll'
			return
		}
		if (ghost && g.mode === 'create') {
			// From the minute pressed to the one under the finger, either way; an hour until it has moved.
			const range = draggedRange(g.pressed, Math.max(0, Math.min(1440, minutesAt(e.clientY))))
			ghost = { ...ghost, top: range.start, bottom: range.end }
			return
		}
		if (!ghost || !g.block || (g.mode !== 'move' && g.mode !== 'resize')) return
		// The CHANGE snaps to 15 minutes, so an event at 10:10 doesn't jump to 10:15 on a jitter.
		const delta = Math.round(dy / PPM / 15) * 15
		if (g.mode === 'resize') {
			ghost = { ...ghost, bottom: Math.min(1440, Math.max(g.block.top + 15, g.block.bottom + delta)) }
		} else {
			const length = g.block.bottom - g.block.top
			const top = Math.max(0, Math.min(1440 - 15, g.block.top + delta))
			ghost = { ...ghost, dayIndex: columnAt(e.clientX), top, bottom: top + length }
		}
	}

	function up(e: PointerEvent) {
		const g = gesture
		if (!g || e.pointerId !== g.pointerId) return
		clearTimeout(g.timer)
		gesture = null
		const dx = e.clientX - g.x
		const dy = e.clientY - g.y
		if (g.mode === 'press') {
			if (g.block) void goto(`/event?id=${encodeURIComponent(g.block.placed.entry.item.fileId)}&o=${g.block.placed.occ.original}`)
			else onnew(days[g.dayIndex], Math.min(1425, Math.floor(minutesAt(e.clientY) / 15) * 15))
			return
		}
		if (g.mode === 'scroll') {
			if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) onshift(dx < 0 ? span : -span)
			return
		}
		if (ghost && g.mode === 'create') onnew(days[g.dayIndex], ghost.top, ghost.bottom - ghost.top)
		else if (ghost && g.block && (g.mode === 'move' || g.mode === 'resize')) drop(g.block, g.dayIndex, ghost, g.mode)
		ghost = null
	}

	function cancel(e: PointerEvent) {
		if (!gesture || e.pointerId !== gesture.pointerId) return
		clearTimeout(gesture.timer)
		gesture = null
		ghost = null
	}

	/** Works out the dropped block's new times (the whole occurrence, not just this day's part). */
	function drop(block: Block, startIndex: number, at: NonNullable<typeof ghost>, mode: 'move' | 'resize') {
		const occ = block.placed.occ
		const start = occ.startMinutes ?? 0
		const length = daysBetween(occ.start, occ.end) * 1440 + (occ.endMinutes ?? 0) - start
		if (mode === 'resize') {
			const newLength = length + (at.bottom - block.bottom)
			if (newLength === length) return
			const end = addMinutes(occ.start, start, newLength)
			onmove(block.placed, { start: occ.start, startMinutes: start, end: end.day, endMinutes: end.minutes })
			return
		}
		const shift = (at.dayIndex - startIndex) * 1440 + (at.top - block.top)
		if (!shift) return
		const s = addMinutes(occ.start, start, shift)
		const e = addMinutes(s.day, s.minutes, length)
		onmove(block.placed, { start: s.day, startMinutes: s.minutes, end: e.day, endMinutes: e.minutes })
	}

	// While dragging, the page must not scroll under the finger.
	$effect(() => {
		if (!columns) return
		const stop = (e: TouchEvent) => {
			if (gesture && (gesture.mode === 'move' || gesture.mode === 'resize' || gesture.mode === 'create')) e.preventDefault()
		}
		columns.addEventListener('touchmove', stop, { passive: false })
		return () => columns?.removeEventListener('touchmove', stop)
	})

	const hours = Array.from({ length: 24 }, (_, h) => h)
</script>

<div class="week" style:--span={span}>
	<div class="head">
		<span class="gutter"></span>
		{#each days as day (day)}
			<span class="head-day" class:today={day === app.today}>
				<span class="wd" class:sunday={weekday(day) === 7}>{WEEKDAY_SHORT[weekday(day) - 1]}</span>
				<span class="dn">{+day.slice(8)}</span>
			</span>
		{/each}
	</div>

	{#if hasAllDayRow}
		<div class="all-day">
			<span class="gutter label">All day</span>
			{#each days as day (day)}
				<div class="all-day-cell">
					{#each allDay.get(day) ?? [] as chip (chip.placed.entry.item.fileId + chip.placed.occ.original)}
						{@const p = chip.placed}
						{@const dl = deadlineOfPlaced(app.deadlines, p)}
						<button type="button" class="chip" style:background={p.entry.color} onclick={() => void goto(`/event?id=${encodeURIComponent(p.entry.item.fileId)}&o=${p.occ.original}`)}>
							{#if chip.from !== null}<span class="from">{timeText(chip.from, app.clock)}</span>{/if}
							<span class="name">{p.entry.label || '(No title)'}</span>
							{#if dl}<DeadlineTag deadline={dl} onColor />{/if}
							{#if chip.until !== null}<span class="until">{timeText(chip.until, app.clock)}</span>{/if}
						</button>
					{/each}
					{#each app.ink.get(day) ?? [] as one (one.entry.item.fileId)}
						<a class="ink" href="/write?day={day}" aria-label="Handwriting on {day}"><InkView ink={one.ink} /></a>
					{/each}
				</div>
			{/each}
		</div>
	{/if}

	<div class="body" bind:this={body}>
		<div class="grid" style:height="{24 * HOUR}px">
			<div class="gutter hours" aria-hidden="true">
				{#each hours as h (h)}
					{#if h}<span style:top="{h * HOUR}px">{hourText(h, app.clock)}</span>{/if}
				{/each}
			</div>
			<div class="columns" bind:this={columns} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={cancel} role="grid" aria-label="Hours. Tap an empty hour to add an event, or long-press and drag over the hours it takes; long-press an event to move it." tabindex="-1">
				{#each days as day, dayIndex (day)}
					<div class="column" class:today={day === app.today} role="row">
						{#each blocks.get(day) ?? [] as block (keyOf(block))}
							{@const dl = deadlineOfPlaced(app.deadlines, block.placed)}
							<div
								class="block"
								class:dragging={ghost?.key === keyOf(block)}
								class:cut-top={block.continuesBefore}
								class:cut-bottom={block.continuesAfter}
								data-block={keyOf(block)}
								role="gridcell"
								tabindex="0"
								aria-label="{block.placed.entry.label || '(No title)'}, {timeText(block.top, app.clock)} to {timeText(block.bottom % 1440, app.clock)}"
								onkeydown={(e) => {
									if (e.key === 'Enter') void goto(`/event?id=${encodeURIComponent(block.placed.entry.item.fileId)}&o=${block.placed.occ.original}`)
								}}
								style:top="{block.top * PPM}px"
								style:height="{Math.max(20, (block.bottom - block.top) * PPM) - 2}px"
								style:left="calc({(block.column / block.columns) * 100}% + 1px)"
								style:width="calc({100 / block.columns}% - 3px)"
								style:--color={block.placed.entry.color}
							>
								<span class="title">{block.placed.entry.label || '(No title)'}</span>
								{#if dl}<span class="tag"><DeadlineTag deadline={dl} onColor /></span>{/if}
								{#if block.bottom - block.top >= 45}<span class="time">{timeText(block.top, app.clock)}</span>{/if}
								<span class="handle" aria-hidden="true"></span>
							</div>
						{/each}
						{#if ghost && ghost.dayIndex === dayIndex}
							<div class="ghost" style:top="{ghost.top * PPM}px" style:height="{(ghost.bottom - ghost.top) * PPM - 2}px" style:--color={ghost.color}>
								<span class="title">{ghost.title || '(No title)'}</span>
								<span class="time">{timeText(ghost.top, app.clock)} – {timeText(ghost.bottom % 1440, app.clock)}</span>
							</div>
						{/if}
						{#if day === app.today}
							<div class="now" style:top="{app.nowMinutes * PPM}px" aria-label="Now"></div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

<style>
	.week {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		--gutter: 48px;
	}
	.head,
	.all-day {
		display: grid;
		grid-template-columns: var(--gutter) repeat(var(--span), 1fr);
		padding-right: 4px;
	}
	.head-day {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 2px 0 6px;
	}
	.wd {
		font-size: 12px;
		font-weight: 700;
		color: var(--muted);
	}
	.sunday {
		color: var(--sunday);
	}
	.dn {
		min-width: 32px;
		height: 32px;
		display: grid;
		place-items: center;
		border-radius: 50%;
		font-size: 18px;
		font-weight: 600;
	}
	.today .dn {
		background: var(--primary);
		color: var(--on-primary);
	}
	.all-day {
		border-bottom: 1px solid var(--outline);
		padding-bottom: 4px;
	}
	.label {
		font-size: 11px;
		color: var(--muted);
		padding: 4px 6px 0 0;
		text-align: right;
	}
	.all-day-cell {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 0 1px;
	}
	.chip {
		/* A timed one lasting days: its start time at the left on its first day, its end time at the right on its last. */
		display: flex;
		align-items: center;
		gap: 4px;
		min-height: 24px;
		padding: 2px 6px;
		border: none;
		border-radius: 6px;
		color: #fff;
		font-size: 12px;
		font-weight: 600;
		text-align: left;
		white-space: nowrap;
		overflow: hidden;
		cursor: pointer;
	}
	.chip .name {
		flex: 1;
		/* A deadline's tag beside it shrinks first: the name keeps a few letters. */
		min-width: 2em;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.chip .from,
	.chip .until {
		flex: none;
		font-weight: 700;
	}
	.ink {
		display: block;
		height: 40px;
		border-radius: 6px;
		background: var(--surface);
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.grid {
		position: relative;
		display: grid;
		grid-template-columns: var(--gutter) 1fr;
		padding-right: 4px;
	}
	.hours {
		position: relative;
	}
	.hours span {
		position: absolute;
		right: 6px;
		transform: translateY(-50%);
		font-size: 11px;
		color: var(--muted);
		white-space: nowrap;
	}
	.columns {
		position: relative;
		display: grid;
		grid-template-columns: repeat(var(--span), 1fr);
		background-image: linear-gradient(var(--outline) 1px, transparent 1px);
		/* One line per hour: the same 56 px as HOUR in the script. */
		background-size: 100% 56px;
		touch-action: pan-y;
		user-select: none;
		-webkit-user-select: none;
		outline: none;
	}
	.column {
		position: relative;
		border-left: 1px solid var(--outline);
		min-width: 0;
	}
	.column.today {
		background: color-mix(in srgb, var(--primary) 5%, transparent);
	}
	.block,
	.ghost {
		position: absolute;
		left: 1px;
		right: 2px;
		display: flex;
		flex-direction: column;
		padding: 2px 5px;
		border-radius: 6px;
		background: color-mix(in srgb, var(--color) 85%, var(--bg));
		color: #fff;
		font-size: 12px;
		line-height: 1.25;
		overflow: hidden;
		cursor: pointer;
		-webkit-touch-callout: none;
	}
	.block.dragging {
		opacity: 0.35;
	}
	.block .tag {
		display: flex;
		min-width: 0;
		max-width: 100%;
	}
	.cut-top {
		border-top-left-radius: 0;
		border-top-right-radius: 0;
	}
	.cut-bottom {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
	}
	.title {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.time {
		opacity: 0.9;
	}
	.handle {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 10px;
	}
	.ghost {
		left: 2px;
		right: 2px;
		z-index: 3;
		box-shadow: var(--shadow);
		outline: 2px solid var(--on-bg);
		pointer-events: none;
	}
	.now {
		position: absolute;
		left: -1px;
		right: 0;
		height: 2px;
		background: var(--now);
		z-index: 2;
		pointer-events: none;
	}
	.now::before {
		content: '';
		position: absolute;
		left: -5px;
		top: -4px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--now);
	}
</style>
