<!--
	The calendar, the start screen: Month (one continuous scroll of weeks, the tapped day's events
	below), Week (1/3/5/7 days of hours) or Schedule. The top bar switches views, searches and goes
	to today; the quick-add bar floats at the bottom. `?day=` (a widget tap) opens that day. Under the
	switches, the phone's own vault: Install the vault on this phone, or how far that is (`VaultBar`; Open Obsidian, a dismissed
	install and an update are in the menu, `MenuRows`), and a
	line for each thing the calendar view shown can't show as Obsidian would (`CalendarView.warnings`), and the
	desktop's line about the view's filters and Limit (`viewWarning`).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { untrack } from 'svelte'
	import { page } from '$app/state'
	import { addDays, parseWhen, parts, type Day, type EditScope, type NewTimes } from '@oxidian/calendar'
	import type { Placed } from '#lib/calendar/entries.ts'
	import { MONTH_LONG, MONTH_SHORT } from '#lib/calendar/format.ts'
	import { weekStartOf } from '#lib/calendar/month-window.ts'
	import { calendarView, type CalendarViewKind, type WeekSpan } from '#lib/calendar/view-state.svelte.ts'
	import { firstLayout, viewWarning } from '#lib/calendar/views.ts'
	import { moveEvent, SCOPE_CHOICES } from '#lib/calendar-ui/actions.ts'
	import DayList from '#lib/calendar-ui/DayList.svelte'
	import MonthView from '#lib/calendar-ui/MonthView.svelte'
	import QuickAdd from '#lib/calendar-ui/QuickAdd.svelte'
	import ScheduleView from '#lib/calendar-ui/ScheduleView.svelte'
	import SearchPanel from '#lib/calendar-ui/SearchPanel.svelte'
	import WeekView from '#lib/calendar-ui/WeekView.svelte'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import Icon from '#lib/components/Icon.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import Row from '#lib/components/Row.svelte'
	import Segmented from '#lib/components/Segmented.svelte'
	import Sheet from '#lib/components/Sheet.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { notices } from '#lib/notices.svelte.ts'
	import { app } from '#lib/state.svelte.ts'
	import OxidianCard from '#lib/vault/OxidianCard.svelte'
	import VaultBar from '#lib/vault/VaultBar.svelte'
	import MenuButton from '#lib/menu/MenuButton.svelte'
	import MenuRows from '#lib/menu/MenuRows.svelte'

	const VIEWS: { value: CalendarViewKind; label: string }[] = [
		{ value: 'month', label: 'Month' },
		{ value: 'week', label: 'Week' },
		{ value: 'schedule', label: 'Schedule' }
	]
	const SPANS: { value: WeekSpan; label: string }[] = [
		{ value: 1, label: '1 day' },
		{ value: 3, label: '3' },
		{ value: 5, label: '5' },
		{ value: 7, label: '7' }
	]

	let month = $state(parts(app.today))
	let searching = $state(false)
	let menuOpen = $state(false)
	let pendingMove = $state<{ placed: Placed; to: NewTimes } | null>(null)

	// A launch or link with ?day= opens that day.
	$effect(() => {
		const day = page.url.searchParams.get('day')
		if (!day || !parseWhen(day)) return
		// Only the URL is a dependency: goTo reads and bumps the view's own state.
		untrack(() => {
			calendarView.goTo(day)
			if (calendarView.view === 'schedule') calendarView.setView('month')
		})
		// Consumed once: coming back from an event must not jump to this day again.
		void goto('/', { replace: true, reset: false })
	})

	if (calendarView.selected === null) calendarView.selected = app.today

	// The calendar view's "Opens on" (and days across), until this phone has chosen a layout of its own.
	$effect(() => {
		const shown = app.calendar?.shown
		if (!shown) return
		const layout = firstLayout(shown.mode, shown.days)
		untrack(() => calendarView.follow(layout))
	})

	/** What the view's filters and Limit can leave out, in the desktop's words; null when nothing. */
	const filtersWarning = $derived(viewWarning(app.calendar, app.settings))

	/** The week view's first day: a 7-day week starts on the week start, shorter spans where asked. */
	const weekFrom = $derived.by((): Day => {
		const base = calendarView.weekFrom ?? app.today
		return calendarView.span === 7 ? weekStartOf(base, app.prefs.weekStart) : base
	})

	const title = $derived.by(() => {
		const thisYear = parts(app.today).y
		if (calendarView.view === 'month') return month.y === thisYear ? MONTH_LONG[month.m - 1] : `${MONTH_SHORT[month.m - 1]} ${month.y}`
		if (calendarView.view === 'week') {
			const p = parts(weekFrom)
			return p.y === thisYear ? MONTH_LONG[p.m - 1] : `${MONTH_SHORT[p.m - 1]} ${p.y}`
		}
		return 'Schedule'
	})

	function today() {
		calendarView.goTo(app.today)
	}

	function shiftWeek(days: number) {
		calendarView.weekFrom = addDays(weekFrom, days)
	}

	function onmove(placed: Placed, to: NewTimes) {
		if (placed.entry.event.rule) pendingMove = { placed, to }
		else void moveEvent(placed, to, 'all')
	}

	async function pickScope(scope: EditScope) {
		const move = pendingMove
		pendingMove = null
		if (move) await moveEvent(move.placed, move.to, scope)
	}

	async function refresh() {
		menuOpen = false
		try {
			await app.refresh()
			notices.show('Up to date')
		} catch (error) {
			// REPORT: shown plainly; the local copy is still there.
			console.error('[oxidian-companion] refresh failed', error)
			notices.show(`Couldn’t refresh: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
		}
	}
</script>

<div class="calendar">
	<TopBar>
		{#snippet center()}<h1 class="title">{title}</h1>{/snippet}
		{#snippet actions()}
			<IconButton icon="search" label="Search events" onclick={() => (searching = true)} />
			<IconButton label="Today, {app.today}" onclick={today}>
				<span class="today-box">{+app.today.slice(8)}</span>
			</IconButton>
			<MenuButton onopen={() => (menuOpen = true)} />
		{/snippet}
	</TopBar>

	<div class="switches">
		<Segmented label="View" options={VIEWS} value={calendarView.view} onchange={(v) => calendarView.setView(v)} />
		{#if calendarView.view === 'week'}
			<div class="week-nav">
				<IconButton icon="back" label="Earlier days" onclick={() => shiftWeek(-calendarView.span)} />
				<Segmented label="Days shown" options={SPANS} value={calendarView.span} onchange={(v) => calendarView.setSpan(v)} />
				<IconButton icon="forward" label="Later days" onclick={() => shiftWeek(calendarView.span)} />
			</div>
		{/if}
	</div>

	<OxidianCard />
	<VaultBar />

	{#if filtersWarning}
		<p class="view-warning"><Icon name="warning" size={16} /><span>{filtersWarning}</span></p>
	{/if}
	{#each app.calendar?.warnings ?? [] as warning, i (i)}
		<p class="view-warning"><Icon name="warning" size={16} /><span>{warning.text}</span></p>
	{/each}

	<main class="content">
		{#if calendarView.view === 'month'}
			<div class="month-pane">
				<MonthView bind:month onselect={(day) => (calendarView.selected = day)} onnew={(day) => void goto(`/edit?day=${day}`)} {onmove} />
			</div>
			<div class="day-pane">
				{#if calendarView.selected}<DayList day={calendarView.selected} />{/if}
			</div>
		{:else if calendarView.view === 'week'}
			<WeekView from={weekFrom} span={calendarView.span} onnew={(day, minutes, length) => void goto(`/edit?day=${day}&time=${minutes}${length ? `&length=${length}` : ''}`)} {onmove} onshift={shiftWeek} />
		{:else}
			<ScheduleView />
		{/if}
	</main>

	<QuickAdd />
</div>

{#if searching}<SearchPanel onclose={() => (searching = false)} />{/if}

<Sheet open={menuOpen} title="Project Oxidian" onclose={() => (menuOpen = false)}>
	<Row icon="pen" label="Write on calendar" onclick={() => void goto(`/write?day=${calendarView.selected ?? app.today}`)} />
	<Row icon="refresh" label="Refresh now" detail={app.status?.lastSync ? `Last synced ${new Date(app.status.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : null} onclick={() => void refresh()} />
	<Row icon="settings" label="Settings" onclick={() => void goto('/settings')} />
	<MenuRows onpick={() => (menuOpen = false)} />
</Sheet>

<ChoiceSheet
	open={!!pendingMove}
	title="Move a repeating event"
	message="Which repetitions should move?"
	choices={SCOPE_CHOICES}
	onpick={(scope) => void pickScope(scope)}
	onclose={() => (pendingMove = null)}
/>

<style>
	.calendar {
		height: 100dvh;
		display: flex;
		flex-direction: column;
	}
	.title {
		margin: 0;
		font-size: 26px;
		font-weight: 800;
		letter-spacing: 0.01em;
	}
	.today-box {
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		border: 2px solid currentColor;
		border-radius: 7px;
		font-size: 13px;
		font-weight: 800;
	}
	.switches {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 0 12px 6px;
	}
	.week-nav {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.week-nav :global(.segmented) {
		flex: 1;
	}
	.view-warning {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin: 0 16px 6px;
		font-size: 13px;
		line-height: 1.35;
		color: var(--warning);
	}
	.view-warning :global(svg) {
		flex: none;
		margin-top: 1px;
	}
	.content {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.month-pane {
		height: 56%;
		min-height: 300px;
	}
	.day-pane {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		border-top: 1px solid var(--outline);
	}
</style>
