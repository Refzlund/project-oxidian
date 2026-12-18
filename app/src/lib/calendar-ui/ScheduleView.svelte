<!--
	@component
	The schedule (Google's schedule view): upcoming days with their events, today first with the
	red now-line between what's over and what's next. Days without events are left out; a week
	heading marks each new week (unless the calendar view shown turns them off). Scrolling down loads more days; "Show past" loads earlier ones.
	Overdue deadlines lead today, wherever their day was (as the desktop's agenda lists them first).
-->
<script lang="ts">
	import { addDays, isoWeek, type Day } from '@oxidian/calendar'
	import { byDay, occurrencesIn, type Placed } from '../calendar/entries'
	import { relativeDayText } from '../calendar/format'
	import Button from '../components/Button.svelte'
	import { app } from '../state.svelte'
	import EventRow from './EventRow.svelte'

	/** How far ahead the schedule ever loads (an empty calendar must not load forever). */
	const MAX_FUTURE_DAYS = 730

	let pastDays = $state(0)
	let futureDays = $state(60)
	let list = $state<HTMLDivElement>()
	let sentinel = $state<HTMLDivElement>()

	const from = $derived(addDays(app.today, -pastDays))
	const to = $derived(addDays(app.today, futureDays))
	const perDay = $derived(byDay(occurrencesIn(app.entries, from, to, app.zone), from, to))
	const days = $derived([...perDay].filter(([day, items]) => items.length || day === app.today))
	/** Deadlines past their day and not done, oldest first: they stay at the top of today until they are. */
	const overdue = $derived.by((): Placed[] => {
		const out: Placed[] = []
		for (const entry of app.entries) {
			const state = app.deadlines.get(entry.item.fileId)
			if (state?.stage === 'overdue') out.push({ entry, occ: state.occurrence })
		}
		return out.sort((a, b) => (a.occ.start < b.occ.start ? -1 : a.occ.start > b.occ.start ? 1 : 0))
	})

	/** True when a timed occurrence on `day` has already started (before the now-line). */
	const isPast = (day: Day, startDay: Day, minutes: number | null) => startDay < day || minutes === null || minutes <= app.nowMinutes

	// Load more days as the end comes into view.
	// Observing again after each growth: a sentinel still in view after loading fires once more.
	$effect(() => {
		void futureDays
		if (!sentinel) return
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting) && futureDays < MAX_FUTURE_DAYS) futureDays = Math.min(MAX_FUTURE_DAYS, futureDays + 60)
		}, { root: list, rootMargin: '400px' })
		observer.observe(sentinel)
		return () => observer.disconnect()
	})

	async function showPast() {
		const before = list?.scrollHeight ?? 0
		pastDays += 30
		// Keep what was on screen where it was.
		await Promise.resolve()
		requestAnimationFrame(() => {
			if (list) list.scrollTop += list.scrollHeight - before
		})
	}

	/** The week headings: the shown calendar view's choice, always in folder mode. */
	const headings = $derived(app.calendar?.shown?.weekHeadings ?? true)

	/** The week heading shown before `day`, when it starts a new week in the list. */
	function weekHeading(index: number): string | null {
		if (!headings) return null
		const day = days[index][0]
		const week = isoWeek(day)
		if (index > 0) {
			const previous = isoWeek(days[index - 1][0])
			if (previous.week === week.week && previous.year === week.year) return null
		}
		return `Week ${week.week} of ${week.year}`
	}
</script>

<div class="schedule" bind:this={list}>
	<div class="past"><Button variant="text" icon="back" onclick={() => void showPast()}>Show past</Button></div>
	{#each days as [day, items], i (day)}
		{@const heading = weekHeading(i)}
		{#if heading}<h3 class="week-heading">{heading}</h3>{/if}
		<section class="day" class:today={day === app.today} aria-label={relativeDayText(day, app.today)}>
			<h4 class="day-title">{relativeDayText(day, app.today)}</h4>
			{#if day === app.today}
				{@const done = items.filter((p) => !p.occ.allDay && isPast(day, p.occ.start, p.occ.startMinutes))}
				{@const allDay = items.filter((p) => p.occ.allDay)}
				{@const later = items.filter((p) => !p.occ.allDay && !isPast(day, p.occ.start, p.occ.startMinutes))}
				{#each overdue as placed (`overdue-${placed.entry.item.fileId}`)}<EventRow {placed} dated={relativeDayText(placed.occ.start, app.today)} />{/each}
				{#each [...allDay, ...done] as placed (placed.entry.item.fileId + placed.occ.original)}<EventRow {placed} {day} />{/each}
				<div class="now" aria-label="Now"></div>
				{#each later as placed (placed.entry.item.fileId + placed.occ.original)}<EventRow {placed} {day} />{/each}
				{#if !items.length && !overdue.length}<p class="empty">Nothing planned today</p>{/if}
			{:else}
				{#each items as placed (placed.entry.item.fileId + placed.occ.original)}<EventRow {placed} {day} />{/each}
			{/if}
		</section>
	{/each}
	<div class="sentinel" bind:this={sentinel}>{futureDays < MAX_FUTURE_DAYS ? 'Loading more days…' : 'Nothing further in the next two years.'}</div>
</div>

<style>
	.schedule {
		height: 100%;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0 8px 120px;
	}
	.past {
		display: flex;
		justify-content: center;
		padding: 4px;
	}
	.week-heading {
		margin: 18px 16px 4px;
		font-size: 13px;
		font-weight: 700;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.day {
		margin-bottom: 4px;
	}
	.day-title {
		margin: 8px 16px 0;
		font-size: 15px;
		font-weight: 700;
	}
	.today .day-title {
		color: var(--primary);
	}
	.now {
		position: relative;
		height: 2px;
		margin: 6px 16px 6px 90px;
		background: var(--now);
	}
	.now::before {
		content: '';
		position: absolute;
		left: -6px;
		top: -4px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--now);
	}
	.empty {
		margin: 4px 16px 8px 92px;
		color: var(--muted);
	}
	.sentinel {
		padding: 24px;
		text-align: center;
		color: var(--faint);
		font-size: 13px;
	}
</style>
