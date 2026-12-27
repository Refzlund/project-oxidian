<!--
	The week-and-day view: hours down the side, 1, 3, 5 or 7 days across, all-day events in a row on
	top, overlapping events side by side, and the red now-line on today. Drag an event to move it,
	its bottom edge to change its end, or empty hours to make one (15-minute steps; Shift for none).
	Arrows, Today, sideways scrolling and swiping move by the days shown.
-->
<script lang="ts">
	import { addDays, daysBetween, parts, type Day, type NewTimes } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import { clockText, hourLabel, rangeTitle, shortWeekday, timeText } from './format'
	import EntryTitle from './EntryTitle.svelte'
	import { icon } from './icon'
	import InkPicture from './InkPicture.svelte'
	import type { CalendarModel } from './model.svelte'
	import { layoutRow } from './month-layout'
	import { draggedRange, movedInGrid, resizedInGrid, shiftedByDays } from './moves'
	import { textOn, type Shown } from './occurrences'
	import { daysForWidth } from './options'
	import { openDayWriter } from '../ink/writer'
	import { dayMenu, followPress, valueUnder } from './press'
	import { clamp, minutesAtY, packColumns, segmentsOn } from './time-grid'
	import { daysFrom, isWeekend, pageStart, pageStep, weekNumberOf } from './weeks'

	interface Props {
		model: CalendarModel
		origin: () => Element | undefined
	}

	let { model, origin }: Props = $props()

	/** The day the view is on; the page is built around it. */
	let anchor = $state<Day>(untrack(() => model.startDay()))
	let scroller: HTMLDivElement | undefined = $state()
	let columns: HTMLDivElement | undefined = $state()
	/** What a drag in progress would make: drawn as a ghost in its column. */
	let pending = $state<{ day: Day; start: number; end: number; color: string; title: string; key: string | null } | null>(null)
	let allDayOpen = $state(false)

	// The Day layout is this view with one column.
	const count = $derived(model.mode === 'day' ? 1 : (model.options.days ?? daysForWidth(model.width)))
	const first = $derived(pageStart(anchor, count, model.options.weekStart))
	const days = $derived(daysFrom(first, count))
	const last = $derived(days[days.length - 1])
	const step = $derived(pageStep(count))
	const hourHeight = $derived(model.narrow ? 44 : 48)
	// One page either side too, so paging shows events at once (the index caches them).
	const shown = $derived(model.between(addDays(first, -step), addDays(last, step)))
	const allDay = $derived(layoutRow(days, shown, allDayOpen ? Infinity : 3, false))
	const allDayLanes = $derived(Math.max(1, allDayOpen ? allDay.lanesWanted : Math.min(3, allDay.lanesWanted)))
	const hasInk = $derived(allDay.ink.some((list) => list.length > 0))
	const placed = $derived(days.map((day) => packColumns(segmentsOn(day, shown))))

	$effect(() => {
		model.title = rangeTitle(first, last)
		model.badge = model.options.weekNumbers ? `Week ${weekNumberOf(first)}` : ''
	})
	$effect(() => {
		model.nav = {
			previous: () => (anchor = addDays(anchor, -step)),
			next: () => (anchor = addDays(anchor, step)),
			today: () => (anchor = model.today),
			jump: (day) => (anchor = day)
		}
		model.focusDay = () => (model.today >= first && model.today <= last ? model.today : first)
	})

	// The first hour shown, on opening and whenever the option changes.
	$effect(() => {
		const hour = model.options.firstHour
		if (scroller) scroller.scrollTop = hour * hourHeight
	})

	/** The minute of the day under a pointer, from the hours grid's top (0–1440). */
	const minuteAt = (e: PointerEvent): number => {
		const rect = columns?.getBoundingClientRect()
		return rect ? clamp(minutesAtY(e.clientY - rect.top, hourHeight), 0, 1440) : 0
	}
	/** The column under a pointer (kept inside the page). */
	const columnAt = (e: PointerEvent): number => {
		const rect = columns?.getBoundingClientRect()
		if (!rect || !rect.width) return 0
		return clamp(Math.floor(((e.clientX - rect.left) / rect.width) * count), 0, count - 1)
	}

	/** Draws the ghost of where `times` would put an event, on its first day. */
	function ghostFor(times: NewTimes, s: Shown) {
		const end = times.end === times.start ? (times.endMinutes ?? 0) : 1440
		pending = { day: times.start, start: times.startMinutes ?? 0, end, color: s.color, title: s.entry.event.title, key: s.key }
	}

	/** A press on an event's body: tap to open, drag to move. */
	function pressSegment(e: PointerEvent, s: Shown) {
		const root = origin()
		if (!root) return
		e.stopPropagation()
		const m0 = minuteAt(e)
		const c0 = columnAt(e)
		const timesAt = (p: PointerEvent) => movedInGrid(s.occurrence, columnAt(p) - c0, minuteAt(p) - m0, !p.shiftKey)
		followPress(e, {
			onTap: (p) => model.activate(s, p, root),
			onDrag: s.entry.pattern ? undefined : (p) => ghostFor(timesAt(p), s),
			onDrop: (p) => {
				pending = null
				void model.move(s, timesAt(p))
			},
			onCancel: () => (pending = null)
		})
	}

	/** A press on an event's bottom edge: drag to change its end. */
	function pressResize(e: PointerEvent, s: Shown) {
		e.stopPropagation()
		const timesAt = (p: PointerEvent) => resizedInGrid(s.occurrence, days[columnAt(p)], minuteAt(p), !p.shiftKey)
		followPress(e, {
			onDrag: s.entry.pattern ? undefined : (p) => ghostFor(timesAt(p), s),
			onDrop: (p) => {
				pending = null
				void model.move(s, timesAt(p))
			},
			onCancel: () => (pending = null)
		})
	}

	/** A press on empty hours: click (or long press) for an hour there, drag for the hours dragged over. */
	function pressEmpty(e: PointerEvent, day: Day) {
		const m0 = minuteAt(e)
		const rangeAt = (p: PointerEvent) => draggedRange(m0, minuteAt(p), !p.shiftKey)
		const create = (range: { start: number; end: number }) => {
			const end = range.end >= 1440 ? { day: addDays(day, 1), minutes: 0 } : { day, minutes: range.end }
			model.newEvent({ start: day, startMinutes: range.start, end })
		}
		followPress(e, {
			// A finger's tap only scrolls or selects; making an event takes a long press.
			onTap: (p) => {
				if (p.pointerType !== 'touch') create(draggedRange(m0, m0, !p.shiftKey))
			},
			onDrag: (p) => {
				const range = rangeAt(p)
				pending = { day, start: range.start, end: range.end, color: 'var(--interactive-accent)', title: '', key: null }
			},
			onDrop: (p) => {
				pending = null
				create(rangeAt(p))
			},
			onCancel: () => (pending = null)
		})
	}

	/** A press on an all-day bar: tap to open, drag sideways to move by days. */
	function pressAllDay(e: PointerEvent, s: Shown) {
		const root = origin()
		if (!root) return
		e.stopPropagation()
		const doc = root.ownerDocument
		const grabbed = valueUnder(doc, e.clientX, e.clientY, 'data-oxc-allday') ?? s.occurrence.start
		const target = (p: PointerEvent) => valueUnder(doc, p.clientX, p.clientY, 'data-oxc-allday')
		followPress(e, {
			onTap: (p) => model.activate(s, p, root),
			onDrag: s.entry.pattern ? undefined : (p) => {
				const rect = root.getBoundingClientRect()
				model.ghost = { key: s.key, title: s.entry.event.title, color: s.color, x: p.clientX - rect.left, y: p.clientY - rect.top, day: target(p) }
			},
			onDrop: (p) => {
				const day = target(p)
				model.ghost = null
				if (day) void model.move(s, shiftedByDays(s.occurrence, daysBetween(grabbed, day)))
			},
			onCancel: () => (model.ghost = null)
		})
	}

	/** A press on an empty all-day cell: click (or long press) for an all-day event. */
	function pressAllDayCell(e: PointerEvent, day: Day) {
		followPress(e, {
			onTap: (p) => {
				if (p.pointerType !== 'touch') model.newEvent({ start: day, startMinutes: null })
			},
			onLongPress: () => {
				model.newEvent({ start: day, startMinutes: null })
				return true
			}
		})
	}

	/** Opens an event from the keyboard. */
	function keyOpen(e: KeyboardEvent, s: Shown) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		const root = origin()
		if (!root) return
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		model.activate(s, new MouseEvent('click', { clientX: rect.left, clientY: rect.bottom, ctrlKey: e.ctrlKey, metaKey: e.metaKey }), root)
	}

	// Sideways scrolling (a trackpad, Shift+wheel) moves a page once it adds up to a clear swipe.
	let wheelSum = 0
	let wheelLock = 0
	function onwheel(e: WheelEvent) {
		const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0
		if (!sideways) return
		e.preventDefault()
		if (performance.now() < wheelLock) return
		wheelSum += sideways
		if (Math.abs(wheelSum) < 80) return
		anchor = addDays(anchor, wheelSum > 0 ? step : -step)
		wheelSum = 0
		wheelLock = performance.now() + 400
	}

	// A quick sideways swipe of a finger moves a page (vertical swipes scroll as usual). The hours carry `data-ignore-swipe`,
	// so on a phone the same stroke doesn't slide Obsidian's sidebar out too (see `shared/own-touches.ts`).
	let swipe: { x: number; y: number; t: number; id: number } | null = null
	function swipeStart(e: PointerEvent) {
		swipe = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId } : null
	}
	function swipeEnd(e: PointerEvent) {
		if (!swipe || e.pointerId !== swipe.id) return
		const dx = e.clientX - swipe.x
		const dy = e.clientY - swipe.y
		const quick = performance.now() - swipe.t < 700
		swipe = null
		if (quick && !pending && Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) anchor = addDays(anchor, dx < 0 ? step : -step)
	}

	const nowTop = $derived((model.nowMinutes / 60) * hourHeight)
	const hours = Array.from({ length: 24 }, (_, h) => h)
</script>

<div class="oxc-week" class:is-narrow={model.narrow} style:--oxc-hour="{hourHeight}px" style:--oxc-cols={count}>
	<div class="oxc-week-head">
		<div class="oxc-week-gutter oxc-week-zone">{model.zone.split('/').pop()?.replace(/_/g, ' ')}</div>
		{#each days as day (day)}
			<div class="oxc-week-headday" class:is-today={day === model.today} class:is-weekend={isWeekend(day)} role="columnheader" tabindex="-1" oncontextmenu={(e) => dayMenu(e) && openDayWriter(model.host, day)}>
				<span class="oxc-week-weekday">{shortWeekday(day).toUpperCase()}</span>
				<span class="oxc-week-date">{parts(day).d}</span>
			</div>
		{/each}
	</div>

	<div class="oxc-week-allday" style:--oxc-lanes={allDayLanes}>
		<div class="oxc-week-gutter oxc-week-allday-label">
			{#if allDay.lanesWanted > 3}
				<button class="clickable-icon" aria-label={allDayOpen ? 'Show fewer' : 'Show all'} onclick={() => (allDayOpen = !allDayOpen)} {@attach icon(allDayOpen ? 'lucide-chevron-up' : 'lucide-chevron-down')}></button>
			{/if}
		</div>
		<div class="oxc-week-allday-row">
			{#each days as day, col (day)}
				<div class="oxc-week-allday-cell" class:is-drop={model.ghost?.day === day} data-oxc-allday={day} role="gridcell" tabindex="-1" onpointerdown={(e) => pressAllDayCell(e, day)} oncontextmenu={(e) => dayMenu(e) && openDayWriter(model.host, day)}>
					{#if hasInk}
						<div class="oxc-week-ink">
							{#each allDay.ink[col] as s (s.key)}
								<button
									class="oxc-week-ink-pic"
									onpointerdown={(e) => e.stopPropagation()}
									onclick={(e) => {
										const root = origin()
										if (root) model.activate(s, e, root)
									}}><span class="oxc-sr-only">Handwriting</span><InkPicture ink={model.ink} file={s.entry.file} /></button
								>
							{/each}
						</div>
					{/if}
				</div>
			{/each}
			<div class="oxc-week-allday-events" class:has-ink={hasInk}>
				{#each allDay.bars as bar (bar.shown.key + bar.startCol)}
					{@const o = bar.shown.occurrence}
					<div
						class="oxc-week-bar"
						class:oxc-draft={bar.shown.draft}
						class:is-open-left={bar.continuesBefore}
						class:is-open-right={bar.continuesAfter}
						class:is-dragged={model.ghost?.key === bar.shown.key}
						style:left="calc({(bar.startCol / count) * 100}% + 2px)"
						style:width="calc({((bar.endCol - bar.startCol + 1) / count) * 100}% - 4px)"
						style:top="{bar.lane * 22}px"
						style:background={bar.shown.color}
						style:color={textOn(bar.shown.color)}
						role="button"
						tabindex="0"
						onpointerdown={(e) => pressAllDay(e, bar.shown)}
						onkeydown={(e) => keyOpen(e, bar.shown)}
					>
						<span class="oxc-week-bar-title">{#if !o.allDay && o.startMinutes !== null && !bar.continuesBefore}{clockText(o.startMinutes, model.options.hour12)}&nbsp;{/if}<EntryTitle text={bar.shown.entry.event.title || '(No title)'} style={bar.shown.entry.style} /></span>
						<!-- A timed entry lasting days shows its end time where it ends (Arthur, 2026-12-17). -->
						{#if !o.allDay && o.endMinutes !== null && !bar.continuesAfter}<span class="oxc-week-bar-end">{clockText(o.endMinutes, model.options.hour12)}</span>{/if}
					</div>
				{/each}
				{#each allDay.more as more, col (col)}
					{#if more}
						<button
							class="oxc-week-more"
							style:left="calc({(col / count) * 100}% + 2px)"
							style:width="calc({100 / count}% - 4px)"
							style:top="{allDay.visibleLanes[col] * 22}px"
							onpointerdown={(e) => e.stopPropagation()}
							onclick={(e) => {
								const root = origin()
								if (root) model.openDay(days[col], e, root)
							}}>+{more} more</button
						>
					{/if}
				{/each}
			</div>
		</div>
	</div>

	<div class="oxc-week-scroll" data-ignore-swipe="true" bind:this={scroller} {onwheel} onpointerdown={swipeStart} onpointerup={swipeEnd}>
		<div class="oxc-week-body" style:height="{24 * hourHeight}px">
			<div class="oxc-week-gutter oxc-week-hours" aria-hidden="true">
				{#each hours as hour (hour)}
					{#if hour > 0}<span class="oxc-week-hour" style:top="{hour * hourHeight}px">{hourLabel(hour, model.options.hour12)}</span>{/if}
				{/each}
			</div>
			<div class="oxc-week-cols" bind:this={columns}>
				{#each days as day, col (day)}
					<div class="oxc-week-col" class:is-today={day === model.today} data-oxc-day={day} role="gridcell" tabindex="-1" onpointerdown={(e) => pressEmpty(e, day)} oncontextmenu={(e) => dayMenu(e) && openDayWriter(model.host, day)}>
						{#each placed[col] as seg (seg.shown.key)}
							{@const o = seg.shown.occurrence}
							{@const tall = (seg.end - seg.start) / 60 * hourHeight}
							<div
								class="oxc-seg"
								class:oxc-draft={seg.shown.draft}
								class:is-short={tall < 34}
								class:is-from-before={seg.fromBefore}
								class:is-into-after={seg.intoAfter}
								class:is-dragged={pending?.key === seg.shown.key}
								style:top="{(seg.start / 60) * hourHeight}px"
								style:height="{Math.max(tall, 18)}px"
								style:left="calc({seg.left * 100}% + 1px)"
								style:width="calc({seg.width * 100}% - 3px)"
								style:background={seg.shown.color}
								style:color={textOn(seg.shown.color)}
								role="button"
								tabindex="0"
								onpointerdown={(e) => pressSegment(e, seg.shown)}
								onkeydown={(e) => keyOpen(e, seg.shown)}
							>
								<span class="oxc-seg-title"><EntryTitle text={seg.shown.entry.event.title || '(No title)'} style={seg.shown.entry.style} /></span>
								<span class="oxc-seg-time">{timeText(o, model.options.hour12, day)}</span>
								{#if seg.shown.entry.event.location}<span class="oxc-seg-place"><span {@attach icon('lucide-map-pin')}></span>{seg.shown.entry.event.location}</span>{/if}
								{#if !seg.intoAfter}
									<div class="oxc-seg-resize" role="presentation" onpointerdown={(e) => pressResize(e, seg.shown)}></div>
								{/if}
							</div>
						{/each}
						{#if pending && pending.day === day}
							<div
								class="oxc-seg-ghost"
								style:top="{(pending.start / 60) * hourHeight}px"
								style:height="{Math.max(((pending.end - pending.start) / 60) * hourHeight, 12)}px"
								style:--oxc-color={pending.color}
							>
								{pending.title}
								{clockText(pending.start, model.options.hour12)} – {clockText(pending.end, model.options.hour12)}
							</div>
						{/if}
						{#if day === model.today}
							<div class="oxc-now" style:top="{nowTop}px" aria-hidden="true"></div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

<style>
	.oxc-week {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		--oxc-gutter: 56px;
	}
	.oxc-week.is-narrow {
		--oxc-gutter: 44px;
	}
	.oxc-week-head,
	.oxc-week-allday {
		display: flex;
		flex: none;
	}
	.oxc-week-gutter {
		flex: none;
		width: var(--oxc-gutter);
	}
	.oxc-week-zone {
		align-self: flex-end;
		padding: 0 4px 2px 0;
		text-align: right;
		font-size: 10px;
		color: var(--text-faint);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.oxc-week-headday {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		padding-bottom: var(--size-4-1);
	}
	.oxc-week-weekday {
		font-size: 11px;
		font-weight: var(--font-medium);
		color: var(--text-muted);
	}
	.oxc-week-date {
		width: 40px;
		height: 40px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		font-size: 22px;
		color: var(--text-normal);
	}
	.is-narrow .oxc-week-date {
		width: 32px;
		height: 32px;
		font-size: 18px;
	}
	.oxc-week-headday.is-weekend .oxc-week-date {
		color: var(--text-muted);
	}
	.oxc-week-headday.is-today .oxc-week-weekday {
		color: var(--interactive-accent);
	}
	.oxc-week-headday.is-today .oxc-week-date {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}
	.oxc-week-allday {
		border-bottom: 1px solid var(--background-modifier-border);
	}
	.oxc-week-allday-label {
		display: flex;
		justify-content: flex-end;
		align-items: flex-start;
	}
	.oxc-week-allday-row {
		position: relative;
		flex: 1;
		display: grid;
		grid-template-columns: repeat(var(--oxc-cols), minmax(0, 1fr));
		min-height: calc(var(--oxc-lanes) * 22px + 4px);
	}
	.oxc-week-allday-cell {
		border-left: 1px solid var(--background-modifier-border);
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
		padding-top: calc(var(--oxc-lanes) * 22px + 2px);
		outline: none;
		touch-action: pan-y;
	}
	.oxc-week-allday-cell.is-drop {
		background: var(--background-modifier-hover);
	}
	.oxc-week-ink {
		display: flex;
		gap: 2px;
		height: 30px;
		padding: 0 2px 2px;
	}
	.oxc-week-ink-pic {
		all: unset;
		flex: 0 1 46px;
		height: 28px;
		cursor: var(--cursor);
		border-radius: var(--radius-s);
	}
	.oxc-week-ink-pic:hover {
		background: var(--background-modifier-hover);
	}
	.oxc-week-allday-events {
		position: absolute;
		inset: 2px 0 auto 0;
		pointer-events: none;
	}
	.oxc-week-bar,
	.oxc-week-more {
		position: absolute;
		box-sizing: border-box;
		height: 20px;
		line-height: 20px;
		padding: 0 6px;
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-medium);
		border-radius: var(--radius-s);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		pointer-events: auto;
		cursor: var(--cursor);
		user-select: none;
		touch-action: pan-y;
	}
	.oxc-week-bar {
		display: flex;
		gap: var(--size-4-2);
	}
	.oxc-week-bar-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.oxc-week-bar-end {
		flex: none;
		opacity: 0.85;
		font-variant-numeric: tabular-nums;
	}
	.oxc-week-bar.is-open-left {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
	}
	.oxc-week-bar.is-open-right {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}
	.oxc-week-more {
		all: unset;
		position: absolute;
		box-sizing: border-box;
		height: 20px;
		padding: 0 6px;
		font-size: var(--font-ui-smaller);
		color: var(--text-muted);
		pointer-events: auto;
		cursor: var(--cursor);
		border-radius: var(--radius-s);
	}
	.oxc-week-more:hover {
		background: var(--background-modifier-hover);
	}
	.oxc-week-scroll {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		overscroll-behavior: contain;
		touch-action: pan-y;
	}
	.oxc-week-body {
		position: relative;
		display: flex;
	}
	.oxc-week-hours {
		position: relative;
	}
	.oxc-week-hour {
		position: absolute;
		right: 6px;
		transform: translateY(-50%);
		font-size: 10px;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.oxc-week-cols {
		position: relative;
		flex: 1;
		display: grid;
		grid-template-columns: repeat(var(--oxc-cols), minmax(0, 1fr));
		background-image: linear-gradient(to bottom, var(--background-modifier-border) 1px, transparent 1px);
		background-size: 100% var(--oxc-hour);
	}
	.oxc-week-col {
		position: relative;
		border-left: 1px solid var(--background-modifier-border);
		outline: none;
		touch-action: pan-y;
	}
	.oxc-seg {
		position: absolute;
		box-sizing: border-box;
		padding: 2px 6px;
		border-radius: var(--radius-s);
		box-shadow: 0 0 0 1px var(--background-primary);
		font-size: var(--font-ui-smaller);
		line-height: 1.25;
		overflow: hidden;
		cursor: var(--cursor);
		user-select: none;
		touch-action: pan-y;
		display: flex;
		flex-direction: column;
	}
	/* A block too short for every line clips the last ones; shrinking them would draw the lines over each other. */
	.oxc-seg > span {
		flex-shrink: 0;
	}
	.oxc-seg.is-short {
		flex-direction: row;
		gap: 4px;
		align-items: baseline;
		padding-top: 0;
		padding-bottom: 0;
	}
	.oxc-seg.is-from-before {
		border-top-left-radius: 0;
		border-top-right-radius: 0;
	}
	.oxc-seg.is-into-after {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
	}
	.oxc-seg:focus-visible {
		outline: 2px solid var(--interactive-accent);
	}
	.is-dragged {
		opacity: 0.4;
	}
	.oxc-seg-title {
		font-weight: var(--font-semibold);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxc-seg-time,
	.oxc-seg-place {
		opacity: 0.85;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.oxc-seg-place {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		--icon-size: 11px;
	}
	.oxc-seg-resize {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 8px;
		cursor: ns-resize;
	}
	.oxc-seg-ghost {
		position: absolute;
		left: 1px;
		right: 3px;
		box-sizing: border-box;
		padding: 2px 6px;
		border: 2px dashed var(--oxc-color);
		border-radius: var(--radius-s);
		background: color-mix(in srgb, var(--oxc-color) 20%, transparent);
		font-size: var(--font-ui-smaller);
		color: var(--text-normal);
		pointer-events: none;
		z-index: 2;
		overflow: hidden;
	}
	.oxc-now {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
		margin-top: -1px;
		background: var(--color-red);
		pointer-events: none;
		z-index: 3;
	}
	.oxc-now::before {
		content: '';
		position: absolute;
		left: -6px;
		top: -5px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: var(--color-red);
	}
</style>
