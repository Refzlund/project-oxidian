<!--
	One week of the month view: seven day cells with their numbers and handwriting, and the week's
	events laid out by `layoutRow` on top. Narrow screens get Samsung-style coloured lines instead
	of titled bars; tapping a day there selects it for the list below the grid.
-->
<script lang="ts">
	import { addDays, daysBetween, parts, type Day } from '@oxidian/calendar'
	import { clockText, shortMonth, timeText } from './format'
	import DeadlineTag from './DeadlineTag.svelte'
	import EntryTitle from './EntryTitle.svelte'
	import { icon } from './icon'
	import InkPicture from './InkPicture.svelte'
	import type { CalendarModel } from './model.svelte'
	import { layoutRow } from './month-layout'
	import { shiftedByDays } from './moves'
	import { textOn, type Shown } from './occurrences'
	import { openDayWriter } from '../ink/writer'
	import { dayMenu, followPress, valueUnder } from './press'
	import { daysFrom, isWeekend, weekNumberOf } from './weeks'

	interface Props {
		model: CalendarModel
		/** The row's first day. */
		start: Day
		/** Where the row sits in the scroll range, and its height, in pixels. */
		y: number
		height: number
		/** `YYYY-MM` of the month in view: other months' days are dimmed. */
		month: string
		/** The selected day (narrow screens), or null. */
		selected: Day | null
		onselect: (day: Day) => void
		/** The view's root, to place popovers and the drag ghost relative to it. */
		origin: () => Element | undefined
	}

	let { model, start, y, height, month, selected, onselect, origin }: Props = $props()

	const narrow = $derived(model.narrow)
	const headerHeight = $derived(narrow ? 24 : 26)
	const laneHeight = $derived(narrow ? 5 : 22)
	const capacity = $derived(Math.max(1, Math.floor((height - headerHeight - 4) / laneHeight)))
	const days = $derived(daysFrom(start, 7))
	const shown = $derived(model.between(start, addDays(start, 6)))
	const layout = $derived(layoutRow(days, shown, capacity))

	/** The number shown in a day: "Dec 1" on the first of a month, as Google writes it. */
	const dayLabel = (day: Day) => (parts(day).d === 1 && !narrow ? `${shortMonth(day)} 1` : String(parts(day).d))
	/** Where an event in `lane` starts, from the row's top. */
	const laneTop = (lane: number) => headerHeight + lane * laneHeight
	/** A column's left edge and a span's width, as CSS. */
	const leftOf = (col: number) => `calc(${(col / 7) * 100}% + 2px)`
	const widthOf = (from: number, to: number) => `calc(${((to - from + 1) / 7) * 100}% - 4px)`

	/** Starts a press on an event: a tap opens it, a drag (after a long press on touch) moves it. */
	function pressEvent(e: PointerEvent, s: Shown) {
		const root = origin()
		if (!root || narrow) return
		e.stopPropagation()
		const doc = root.ownerDocument
		const grabbed = valueUnder(doc, e.clientX, e.clientY, 'data-oxc-day') ?? s.occurrence.start
		const ghostAt = (p: PointerEvent) => {
			const rect = root.getBoundingClientRect()
			model.ghost = {
				key: s.key,
				title: s.entry.event.title || '(No title)',
				color: s.color,
				x: p.clientX - rect.left,
				y: p.clientY - rect.top,
				day: valueUnder(doc, p.clientX, p.clientY, 'data-oxc-day')
			}
		}
		followPress(e, {
			onTap: (p) => model.activate(s, p, root),
			onDrag: s.entry.pattern ? undefined : ghostAt,
			onDrop: (p) => {
				const target = valueUnder(doc, p.clientX, p.clientY, 'data-oxc-day')
				model.ghost = null
				if (!target) return
				void model.move(s, shiftedByDays(s.occurrence, daysBetween(grabbed, target)))
			},
			onCancel: () => (model.ghost = null)
		})
	}

	/** Starts a press on a day's empty space: click to make an event, long press on touch, tap to open or select. */
	function pressDay(e: PointerEvent, day: Day, col: number) {
		const root = origin()
		if (!root) return
		followPress(e, {
			onTap: (p) => {
				if (narrow) return onselect(day)
				if (p.pointerType === 'touch') {
					if (layout.more[col] || layoutCount(col)) model.openDay(day, p, root)
					return
				}
				model.newEvent({ start: day, startMinutes: null })
			},
			onLongPress: () => {
				model.newEvent({ start: day, startMinutes: null })
				return true
			}
		})
	}

	/** How many events are drawn in a column (bars crossing it and its timed items). */
	const layoutCount = (col: number) => layout.bars.filter((b) => b.startCol <= col && b.endCol >= col).length + layout.items.filter((i) => i.col === col).length

	/** Opens an event from the keyboard, placing its preview at the element. */
	function keyOpen(e: KeyboardEvent, s: Shown) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		const root = origin()
		if (!root) return
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		model.activate(s, new MouseEvent('click', { clientX: rect.left, clientY: rect.bottom, ctrlKey: e.ctrlKey, metaKey: e.metaKey }), root)
	}

	/** The first event's colour on a day, to tint the cell on narrow screens (Samsung's month). */
	const tintOf = (col: number) => {
		const bar = layout.bars.find((b) => b.startCol <= col && b.endCol >= col)
		return bar?.shown.color ?? layout.items.find((i) => i.col === col)?.shown.color ?? null
	}
</script>

<div class="oxc-mrow" class:is-narrow={narrow} style:top="{y}px" style:height="{height}px">
	{#if model.options.weekNumbers}
		<div class="oxc-weeknum">{weekNumberOf(start)}</div>
	{/if}
	<div class="oxc-mrow-days">
		{#each days as day, col (day)}
			{@const tint = narrow ? tintOf(col) : null}
			<div
				class="oxc-day"
				class:is-other-month={day.slice(0, 7) !== month}
				class:is-today={day === model.today}
				class:is-weekend={isWeekend(day)}
				class:is-selected={day === selected}
				class:is-drop={model.ghost?.day === day}
				style:--oxc-tint={tint}
				data-oxc-day={day}
				role="gridcell"
				tabindex="-1"
				onpointerdown={(e) => pressDay(e, day, col)}
				oncontextmenu={(e) => dayMenu(e) && openDayWriter(model.host, day)}
				onkeydown={(e) => {
					if (e.key === 'Enter') model.newEvent({ start: day, startMinutes: null })
				}}
			>
				<div class="oxc-day-head" style:height="{headerHeight}px">
					<span class="oxc-daynum">{dayLabel(day)}</span>
				</div>
				{#if layout.ink[col].length}
					<div class="oxc-day-ink" style:top="{headerHeight}px">
						{#each layout.ink[col] as s (s.key)}
							<div class="oxc-day-ink-layer"><InkPicture ink={model.ink} file={s.entry.file} label="Handwriting" /></div>
						{/each}
					</div>
				{/if}
			</div>
		{/each}

		<div class="oxc-mrow-events">
			{#each layout.bars as bar (bar.shown.key + bar.startCol)}
				{@const o = bar.shown.occurrence}
				{@const dl = model.deadlineOf(bar.shown)}
				<div
					class="oxc-bar"
					class:oxc-deadline={dl && !narrow}
					class:oxc-draft={bar.shown.draft}
					class:is-open-left={bar.continuesBefore}
					class:is-open-right={bar.continuesAfter}
					class:is-dragged={model.ghost?.key === bar.shown.key}
					style:left={leftOf(bar.startCol)}
					style:width={widthOf(bar.startCol, bar.endCol)}
					style:top="{laneTop(bar.lane)}px"
					style:background={dl && !narrow ? null : bar.shown.color}
					style:color={dl && !narrow ? null : textOn(bar.shown.color)}
					style:--oxc-color={bar.shown.color}
					role="button"
					tabindex={bar.shown.draft ? -1 : 0}
					aria-hidden={bar.shown.draft ? 'true' : undefined}
					onpointerdown={(e) => pressEvent(e, bar.shown)}
					onkeydown={(e) => keyOpen(e, bar.shown)}
				>
					<span class="oxc-sr-only">{bar.shown.entry.event.title}, {timeText(o, model.options.hour12)}{dl ? `, deadline: ${dl.countdown}` : ''}</span>
					{#if dl && !narrow}
						<DeadlineTag deadline={dl} title={bar.shown.entry.event.title || '(No title)'} style={bar.shown.entry.style} time={!o.allDay && !bar.continuesBefore && o.startMinutes !== null ? clockText(o.startMinutes, model.options.hour12) : null} />
					{:else if !narrow}
						{#if !o.allDay && !bar.continuesBefore && o.startMinutes !== null}<span class="oxc-time">{clockText(o.startMinutes, model.options.hour12)}</span>{/if}
						<span class="oxc-title"><EntryTitle text={bar.shown.entry.event.title || '(No title)'} style={bar.shown.entry.style} /></span>
						<!-- A timed entry over several days shows its end time where it ends, as the week view does. -->
						{#if !o.allDay && !bar.continuesAfter && o.endMinutes !== null}<span class="oxc-bar-end">{clockText(o.endMinutes, model.options.hour12)}</span>{/if}
					{/if}
				</div>
			{/each}
			{#each layout.items as item (item.shown.key)}
				{@const o = item.shown.occurrence}
				{@const dl = model.deadlineOf(item.shown)}
				<div
					class="oxc-item"
					class:oxc-deadline={dl && !narrow}
					class:oxc-draft={item.shown.draft}
					class:is-dragged={model.ghost?.key === item.shown.key}
					style:left={leftOf(item.col)}
					style:width={widthOf(item.col, item.col)}
					style:top="{laneTop(item.lane)}px"
					style:--oxc-color={item.shown.color}
					role="button"
					tabindex={item.shown.draft ? -1 : 0}
					aria-hidden={item.shown.draft ? 'true' : undefined}
					onpointerdown={(e) => pressEvent(e, item.shown)}
					onkeydown={(e) => keyOpen(e, item.shown)}
				>
					<span class="oxc-sr-only">{item.shown.entry.event.title}, {timeText(o, model.options.hour12)}{dl ? `, deadline: ${dl.countdown}` : ''}</span>
					{#if dl && !narrow}
						<DeadlineTag deadline={dl} title={item.shown.entry.event.title || '(No title)'} style={item.shown.entry.style} time={o.startMinutes === null ? null : clockText(o.startMinutes, model.options.hour12)} />
					{:else if !narrow}
						<span class="oxc-dot"></span>
						<span class="oxc-time">{o.startMinutes === null ? '' : clockText(o.startMinutes, model.options.hour12)}</span>
						<span class="oxc-title"><EntryTitle text={item.shown.entry.event.title || '(No title)'} style={item.shown.entry.style} /></span>
						{#if item.shown.entry.event.location}<span class="oxc-pin" {@attach icon('lucide-map-pin')}></span>{/if}
					{/if}
				</div>
			{/each}
			{#each layout.more as count, col (col)}
				{#if count && !narrow}
					<button
						class="oxc-more"
						style:left={leftOf(col)}
						style:width={widthOf(col, col)}
						style:top="{laneTop(layout.visibleLanes[col])}px"
						onpointerdown={(e) => e.stopPropagation()}
						onclick={(e) => {
							const root = origin()
							if (root) model.openDay(days[col], e, root)
						}}>+{count} more</button
					>
				{/if}
			{/each}
		</div>
	</div>
</div>

<style>
	.oxc-mrow {
		position: absolute;
		left: 0;
		right: 0;
		display: flex;
		border-bottom: 1px solid var(--background-modifier-border);
		box-sizing: border-box;
	}
	.oxc-weeknum {
		flex: none;
		width: 28px;
		padding-top: 6px;
		text-align: center;
		font-size: var(--font-ui-smaller);
		color: var(--text-faint);
		background: var(--background-secondary);
	}
	.oxc-mrow-days {
		position: relative;
		flex: 1;
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}
	.oxc-day {
		position: relative;
		border-left: 1px solid var(--background-modifier-border);
		overflow: hidden;
		outline: none;
		cursor: default;
		touch-action: pan-y;
	}
	.oxc-day.is-drop {
		background: var(--background-modifier-hover);
	}
	.oxc-day-head {
		display: flex;
		justify-content: center;
		align-items: center;
	}
	.oxc-daynum {
		min-width: 22px;
		height: 22px;
		padding: 0 4px;
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: 11px;
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-medium);
		color: var(--text-normal);
	}
	.oxc-day.is-weekend .oxc-daynum {
		color: var(--text-muted);
	}
	/* Another month's day: a shaded, faintly hatched cell, so it reads as "not this month" at a glance
	   (a faint number alone was too easy to miss). */
	/* The shading is a layer under the cell's contents that fades in and out, so scrolling into another
	   month shifts it smoothly (a striped background-image can't be transitioned itself). */
	.oxc-day {
		isolation: isolate;
	}
	.oxc-day::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		pointer-events: none;
		background-color: color-mix(in srgb, var(--background-secondary) 55%, transparent);
		background-image: repeating-linear-gradient(-45deg, transparent 0 9px, color-mix(in srgb, var(--background-modifier-border) 22%, transparent) 9px 10px);
		opacity: 0;
	}
	.oxc-day.is-other-month::before {
		opacity: 1;
	}
	/* Muted rather than faint: on the shaded cell faint text falls below 4.5:1, and the shading already
	   tells the other month apart. */
	.oxc-day.is-other-month .oxc-daynum {
		color: var(--text-muted);
		font-weight: var(--font-normal);
	}
	/* A drag over another month's day still shows where it lands. */
	.oxc-day.is-other-month.is-drop::before {
		opacity: 0;
	}
	@media (prefers-reduced-motion: no-preference) {
		.oxc-day::before {
			transition: opacity 0.35s ease;
		}
		.oxc-daynum {
			transition: color 0.35s ease;
		}
	}
	.oxc-day.is-today .oxc-daynum {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}
	.oxc-day-ink {
		position: absolute;
		left: 2px;
		right: 2px;
		bottom: 2px;
		pointer-events: none;
	}
	.oxc-day-ink-layer {
		position: absolute;
		inset: 0;
	}
	.oxc-mrow-events {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.oxc-bar,
	.oxc-item,
	.oxc-more {
		position: absolute;
		box-sizing: border-box;
		height: 20px;
		pointer-events: auto;
		font-size: var(--font-ui-smaller);
		line-height: 20px;
		white-space: nowrap;
		overflow: hidden;
		cursor: var(--cursor);
		touch-action: pan-y;
		user-select: none;
	}
	.oxc-bar {
		display: flex;
		padding: 0 6px;
		border-radius: var(--radius-s);
		font-weight: var(--font-medium);
	}
	.oxc-bar.is-open-left {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
	}
	.oxc-bar.is-open-right {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}
	.oxc-item {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 4px;
		border-radius: var(--radius-s);
		color: var(--text-normal);
	}
	/* A deadline's tag: the entry's colour as a stripe and a light wash, the text in the theme's colour,
	   so the countdown's urgency colour reads on it. */
	.oxc-bar.oxc-deadline,
	.oxc-item.oxc-deadline {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 4px 0 6px;
		border-left: 3px solid var(--oxc-color);
		background: color-mix(in srgb, var(--oxc-color) 16%, var(--background-primary));
		color: var(--text-normal);
		font-weight: var(--font-medium);
	}
	.oxc-item:hover,
	.oxc-bar:hover {
		filter: brightness(1.08);
	}
	.oxc-item:hover {
		background: var(--background-modifier-hover);
	}
	.oxc-bar:focus-visible,
	.oxc-item:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}
	.is-dragged {
		opacity: 0.4;
	}
	.oxc-dot {
		flex: none;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--oxc-color);
	}
	.oxc-time {
		flex: none;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.oxc-bar .oxc-title {
		flex: 1;
		min-width: 0;
	}
	.oxc-bar-end {
		flex: none;
		margin-left: 6px;
		opacity: 0.85;
		font-variant-numeric: tabular-nums;
	}
	.oxc-bar .oxc-time {
		color: inherit;
		opacity: 0.85;
		margin-right: 4px;
	}
	.oxc-title {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.oxc-pin {
		flex: none;
		display: inline-flex;
		color: var(--text-faint);
		--icon-size: 11px;
	}
	.oxc-more {
		all: unset;
		position: absolute;
		box-sizing: border-box;
		height: 20px;
		padding: 0 6px;
		pointer-events: auto;
		font-size: var(--font-ui-smaller);
		line-height: 20px;
		font-weight: var(--font-medium);
		color: var(--text-muted);
		border-radius: var(--radius-s);
		cursor: var(--cursor);
	}
	.oxc-more:hover {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	/* Narrow screens: Samsung's month — tinted days, numbers on top, a coloured line per event. */
	.is-narrow .oxc-day {
		margin: 2px;
		border-left: none;
		border-radius: var(--radius-m);
		background: color-mix(in srgb, var(--oxc-tint, transparent) 16%, var(--background-secondary));
	}
	.is-narrow .oxc-day.is-other-month {
		opacity: 0.55;
	}
	/* Narrow screens dim the whole tinted day instead of shading it. */
	.is-narrow .oxc-day::before {
		display: none;
	}
	@media (prefers-reduced-motion: no-preference) {
		.is-narrow .oxc-day {
			transition: opacity 0.35s ease;
		}
	}
	.is-narrow .oxc-day.is-selected {
		box-shadow: inset 0 0 0 1.5px var(--text-muted);
	}
	.is-narrow .oxc-day.is-today .oxc-daynum {
		background: var(--text-normal);
		color: var(--background-primary);
		border-radius: var(--radius-s);
	}
	.is-narrow .oxc-day.is-weekend .oxc-daynum {
		color: var(--text-muted);
	}
	.is-narrow.oxc-mrow {
		border-bottom: none;
	}
	.is-narrow .oxc-weeknum {
		background: none;
		width: 20px;
	}
	.is-narrow .oxc-bar,
	.is-narrow .oxc-item {
		height: 3px;
		padding: 0;
		border-radius: 2px;
		pointer-events: none;
	}
	.is-narrow .oxc-item {
		background: var(--oxc-color);
	}
</style>
