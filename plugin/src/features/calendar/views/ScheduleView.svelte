<!--
	The schedule: upcoming events grouped by day from today (or a chosen day), days without events
	left out, the red now-line among today's events. Scrolling to the end loads further days; Show
	past loads earlier ones above without moving what is on screen.
-->
<script lang="ts">
	import { addDays, daysBetween, parts, type Day } from '@oxidian/calendar'
	import { rangeTitle, shortMonth, shortWeekday, timeText, weekHeading } from './format'
	import EntryTitle from './EntryTitle.svelte'
	import { icon } from './icon'
	import InkPicture from './InkPicture.svelte'
	import type { CalendarModel } from './model.svelte'
	import type { Shown } from './occurrences'
	import { scheduleRows } from './schedule-rows'
	import { tick, untrack } from 'svelte'

	interface Props {
		model: CalendarModel
		origin: () => Element | undefined
	}

	let { model, origin }: Props = $props()

	/** Days loaded per step, forward and back. */
	const STEP = 42
	/** The furthest ahead scrolling loads, so an empty base can't load forever. */
	const HORIZON_DAYS = 365 * 10

	/** The day the list starts at (today, or a jumped-to day), the earliest loaded, and the last. */
	// Opens on today (or the day the previous layout was on); later days come from the toolbar, not from
	// the clock crossing midnight.
	const opening = untrack(() => model.startDay())
	let start = $state<Day>(opening)
	let from = $state<Day>(opening)
	let to = $state<Day>(addDays(opening, STEP * 2))
	let scroller: HTMLDivElement | undefined = $state()
	let sentinel: HTMLDivElement | undefined = $state()

	const rows = $derived(scheduleRows(model.between(from, to), from, to, model.today, model.nowMinutes, model.options.weekHeadings, model.options.weekStart))
	const hour12 = $derived(model.options.hour12)

	$effect(() => {
		model.title = rangeTitle(start, to)
		model.badge = ''
	})
	$effect(() => {
		model.nav = {
			previous: () => restart(addDays(start, -7)),
			next: () => restart(addDays(start, 7)),
			today: () => restart(model.today),
			jump: (day) => restart(day)
		}
		model.focusDay = () => start
	})

	/** Starts the list over at `day`. */
	function restart(day: Day) {
		start = day
		from = day
		to = addDays(day, STEP * 2)
		if (scroller) scroller.scrollTop = 0
	}

	/** Loads earlier days above, keeping what is on screen where it is. */
	async function showPast() {
		if (!scroller) {
			from = addDays(from, -STEP)
			return
		}
		const before = scroller.scrollHeight - scroller.scrollTop
		from = addDays(from, -STEP)
		await tick()
		scroller.scrollTop = scroller.scrollHeight - before
	}

	/** Loads further days when the end of the list comes into view; again while it stays in view. */
	$effect(() => {
		if (!scroller || !sentinel) return
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void loadMore()
			},
			{ root: scroller, rootMargin: '0px 0px 600px 0px' }
		)
		observer.observe(sentinel)
		return () => observer.disconnect()
	})
	let loading = false
	async function loadMore() {
		if (loading) return
		loading = true
		try {
			// A quiet stretch adds no rows, so the end stays in view: keep loading until it moves away.
			for (let i = 0; i < 10 && daysBetween(start, to) < HORIZON_DAYS; i++) {
				to = addDays(to, STEP)
				await tick()
				if (!scroller || !sentinel) break
				const gap = sentinel.getBoundingClientRect().top - scroller.getBoundingClientRect().bottom
				if (gap > 600) break
			}
		} finally {
			loading = false
		}
	}

	/** Opens a row's event (or its note, with Ctrl/Cmd). */
	function open(shown: Shown, e: MouseEvent) {
		const root = origin()
		if (root) model.activate(shown, e, root)
	}

	/** Opens a row from the keyboard. */
	function keyOpen(e: KeyboardEvent, shown: Shown) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		open(shown, new MouseEvent('click', { clientX: rect.left, clientY: rect.bottom, ctrlKey: e.ctrlKey, metaKey: e.metaKey }))
	}

	/** "14 – 20 Dec" for a week heading's dates. */
	const weekDates = (first: Day) => {
		const last = addDays(first, 6)
		return shortMonth(first) === shortMonth(last) ? `${parts(first).d} – ${parts(last).d} ${shortMonth(last)}` : `${parts(first).d} ${shortMonth(first)} – ${parts(last).d} ${shortMonth(last)}`
	}
	const quietWeek = (index: number) => {
		const next = rows[index + 1]
		return !next || next.kind === 'week'
	}
</script>

<div class="oxc-schedule" class:is-narrow={model.narrow} bind:this={scroller}>
	<div class="oxc-schedule-past">
		<button class="mod-muted" onclick={() => void showPast()}><span {@attach icon('lucide-history')}></span>Show past</button>
	</div>
	{#each rows as row, index (row.key)}
		{#if row.kind === 'week'}
			<div class="oxc-schedule-week">
				<span class="oxc-schedule-week-name">{weekHeading(addDays(row.start, 3))}</span>
				<span class="oxc-schedule-week-dates">{weekDates(row.start)}</span>
				{#if quietWeek(index)}<span class="oxc-schedule-week-empty">Nothing planned</span>{/if}
			</div>
		{:else}
			{@const isToday = row.day === model.today}
			<div class="oxc-schedule-day" class:is-today={isToday} class:is-past={row.day < model.today}>
				<button class="oxc-schedule-date" onclick={() => model.newEvent({ start: row.day, startMinutes: null })}>
					<span class="oxc-sr-only">New event on</span>
					<span class="oxc-schedule-num">{parts(row.day).d}</span>
					<span class="oxc-schedule-wd">{shortMonth(row.day).toUpperCase()}, {shortWeekday(row.day).toUpperCase()}</span>
				</button>
				<div class="oxc-schedule-items">
					{#each row.items as shown, i (shown.key)}
						{@const ink = shown.entry.event.ink}
						{#if row.nowAt === i}<div class="oxc-schedule-now"><span class="oxc-sr-only">Now</span></div>{/if}
						<div
							class="oxc-schedule-row"
							class:oxc-draft={shown.draft}
							role="button"
							tabindex={shown.draft ? -1 : 0}
							aria-hidden={shown.draft ? 'true' : undefined}
							onclick={(e) => open(shown, e)}
							onkeydown={(e) => keyOpen(e, shown)}
						>
							<span class="oxc-schedule-dot" style:background={shown.color}></span>
							<span class="oxc-schedule-time">{timeText(shown.occurrence, hour12, row.day)}</span>
							<span class="oxc-schedule-title"><EntryTitle text={ink ? 'Handwriting' : shown.entry.event.title || '(No title)'} style={shown.entry.style} /></span>
							{#if ink}
								<span class="oxc-schedule-ink"><InkPicture ink={model.ink} file={shown.entry.file} /></span>
							{:else if shown.entry.event.location}
								<span class="oxc-schedule-place"><span {@attach icon('lucide-map-pin')}></span>{shown.entry.event.location}</span>
							{/if}
						</div>
					{/each}
					{#if row.nowAt === row.items.length}<div class="oxc-schedule-now"><span class="oxc-sr-only">Now</span></div>{/if}
				</div>
			</div>
		{/if}
	{/each}
	<div class="oxc-schedule-end" bind:this={sentinel}>
		{daysBetween(start, to) >= HORIZON_DAYS ? 'Nothing further ahead.' : 'Loading…'}
	</div>
</div>

<style>
	.oxc-schedule {
		height: 100%;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0 var(--size-4-3);
	}
	.oxc-schedule-past {
		display: flex;
		justify-content: center;
		padding: var(--size-4-2) 0;
	}
	.oxc-schedule-past button {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		--icon-size: var(--icon-xs);
	}
	.oxc-schedule-week {
		display: flex;
		align-items: baseline;
		gap: var(--size-4-2);
		padding: var(--size-4-3) 0 var(--size-4-1);
		border-bottom: 1px solid var(--background-modifier-border);
	}
	.oxc-schedule-week-name {
		font-weight: var(--font-semibold);
	}
	.oxc-schedule-week-dates,
	.oxc-schedule-week-empty {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxc-schedule-week-empty {
		margin-left: auto;
		color: var(--text-faint);
	}
	.oxc-schedule-day {
		display: flex;
		gap: var(--size-4-3);
		padding: var(--size-4-2) 0;
		border-bottom: 1px solid var(--background-modifier-border);
	}
	.oxc-schedule-day.is-past {
		opacity: 0.7;
	}
	.oxc-schedule-date {
		all: unset;
		flex: none;
		width: 7.5em;
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		align-self: flex-start;
		cursor: var(--cursor);
	}
	.is-narrow .oxc-schedule-date {
		width: 4.2em;
		flex-direction: column;
		align-items: flex-start;
		gap: 0;
	}
	.oxc-schedule-num {
		min-width: 32px;
		height: 32px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		font-size: var(--font-ui-large);
		font-weight: var(--font-medium);
	}
	.is-today .oxc-schedule-num {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}
	.oxc-schedule-wd {
		font-size: 11px;
		font-weight: var(--font-medium);
		color: var(--text-muted);
	}
	.oxc-schedule-items {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-height: 32px;
	}
	.oxc-schedule-row {
		display: flex;
		align-items: center;
		gap: var(--size-4-3);
		padding: var(--size-4-1) var(--size-4-2);
		border-radius: var(--radius-s);
		cursor: var(--cursor);
	}
	.oxc-schedule-row:hover,
	.oxc-schedule-row:focus-visible {
		background: var(--background-modifier-hover);
		outline: none;
	}
	.oxc-schedule-dot {
		flex: none;
		width: 12px;
		height: 12px;
		border-radius: 50%;
	}
	.oxc-schedule-time {
		flex: none;
		width: 9em;
		font-variant-numeric: tabular-nums;
		color: var(--text-normal);
	}
	.is-narrow .oxc-schedule-time {
		width: 6.5em;
		font-size: var(--font-ui-smaller);
	}
	.oxc-schedule-title {
		flex: 1;
		min-width: 0;
		font-weight: var(--font-medium);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxc-schedule-place {
		flex: 0 1 auto;
		min-width: 0;
		display: inline-flex;
		align-items: center;
		gap: 2px;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		--icon-size: 12px;
	}
	.is-narrow .oxc-schedule-place {
		display: none;
	}
	.oxc-schedule-ink {
		flex: none;
		width: 64px;
		height: 36px;
	}
	.oxc-schedule-now {
		position: relative;
		height: 2px;
		margin: 6px 0 6px 6px;
		background: var(--color-red);
	}
	.oxc-schedule-now::before {
		content: '';
		position: absolute;
		left: -6px;
		top: -5px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: var(--color-red);
	}
	.oxc-schedule-end {
		padding: var(--size-4-4) 0;
		text-align: center;
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
	}
</style>
