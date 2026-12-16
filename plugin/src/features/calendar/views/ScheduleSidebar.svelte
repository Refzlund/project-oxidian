<!--
	The Schedule in the right sidebar: which calendar it follows (a base's view, or every event note), a
	Deadlines section (Bars or Rings, the plugin setting), then the coming days. A deadline is selected by a click and opened by a second one; a day's entry opens at once.
-->
<script lang="ts">
	import type { DeadlineState, Occurrence } from '@oxidian/calendar'
	import type { AgendaDeadline } from './agenda'
	import { clockText, shortDate, timeText } from './format'
	import { BARS_SHOWN, EVERY_NOTE, type ScheduleSidebarState } from './schedule-sidebar.svelte'

	interface Props {
		state: ScheduleSidebarState
		/** Opens a note (a modifier click in a new tab). */
		open: (path: string, e: MouseEvent | KeyboardEvent) => void
		/** Follows another calendar (`path.base#View`, or `EVERY_NOTE`); saved in the plugin's settings. */
		follow: (source: string) => void
	}

	let { state, open, follow }: Props = $props()

	/** The urgency colour, or the muted text colour while it's far off. */
	const urgency = (d: DeadlineState) => d.color ?? 'var(--text-muted)'

	/** First click selects, a click on the selected one opens it. */
	function pick(d: AgendaDeadline, e: MouseEvent | KeyboardEvent) {
		if (state.selected === d.path) open(d.path, e)
		else state.selected = d.path
	}

	function keyPick(d: AgendaDeadline, e: KeyboardEvent) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		pick(d, e)
	}

	/** A row's time: the start on its first day, else "Until 13:00" / "All day" as the views word it. */
	const startText = (o: Occurrence, day: string) => (o.allDay || o.startMinutes === null || o.start !== day ? timeText(o, state.hour12, day) : clockText(o.startMinutes, state.hour12))

	const dayTitle = (day: string) => (day === state.today ? `Today · ${shortDate(day)}` : shortDate(day, Number(state.today.slice(0, 4))))

	/** The ring's circumference, for the progress arc (r = 15). */
	const CIRCLE = 2 * Math.PI * 15
</script>

{#snippet countdown(d: DeadlineState)}
	{#if d.stage === 'overdue'}
		<span class="oxs-late">{d.countdown}</span>
	{:else}
		<span class="oxs-count" style:color={urgency(d)}>{d.countdown}</span>
	{/if}
{/snippet}

<div class="oxs-root">
	<label class="oxs-source">
		<span class="oxs-source-label">Calendar</span>
		<select class="dropdown" value={state.source} onchange={(e) => follow(e.currentTarget.value)}>
			<option value={EVERY_NOTE}>Every event note</option>
			{#each state.sources as source (source.value)}<option value={source.value}>{source.label}</option>{/each}
			{#if state.source !== EVERY_NOTE && !state.sources.some((s) => s.value === state.source)}<option value={state.source}>{state.source} (not found)</option>{/if}
		</select>
	</label>
	{#if state.problem}<div class="oxs-problem">{state.problem}</div>{/if}

	{#if state.agenda.deadlines.length}
		<section class="oxs-section" aria-label="Deadlines">
			<h4 class="oxs-heading">Deadlines</h4>
			{#if state.style === 'rings'}
				<div class="oxs-rings">
					{#each state.agenda.deadlines as d (d.path)}
						<div
							class="oxs-ring"
							class:is-selected={state.selected === d.path}
							role="button"
							aria-pressed={state.selected === d.path}
							tabindex="0"
							aria-label="{d.title}, {d.state.countdown}"
							onclick={(e) => pick(d, e)}
							onkeydown={(e) => keyPick(d, e)}
						>
							<svg viewBox="0 0 36 36" width="40" height="40" aria-hidden="true">
								<circle cx="18" cy="18" r="15" class="oxs-ring-track" />
								<circle cx="18" cy="18" r="15" class="oxs-ring-arc" stroke={urgency(d.state)} stroke-dasharray="{d.state.progress * CIRCLE} {CIRCLE}" />
								<circle cx="18" cy="18" r="4" fill={d.color} />
							</svg>
							<span class="oxs-ring-title">{d.title}</span>
							{@render countdown(d.state)}
						</div>
					{/each}
				</div>
			{:else}
				{#each state.barDeadlines as d (d.path)}
					<div
						class="oxs-bar"
						class:is-selected={state.selected === d.path}
						style:--oxs-color={d.color}
						role="button"
						aria-pressed={state.selected === d.path}
						tabindex="0"
						aria-label="{d.title}, {d.state.countdown}"
						onclick={(e) => pick(d, e)}
						onkeydown={(e) => keyPick(d, e)}
					>
						<span class="oxs-dot"></span>
						<span class="oxs-bar-body">
							<span class="oxs-bar-line">
								<span class="oxs-title">{d.title}</span>
								{@render countdown(d.state)}
							</span>
							<span class="oxs-track"><span class="oxs-fill" style:width="{Math.round(d.state.progress * 100)}%" style:background={urgency(d.state)}></span></span>
						</span>
					</div>
				{/each}
				{#if state.folded > 0}
					<button class="oxs-more" onclick={() => (state.allDeadlines = true)}>+{state.folded} more</button>
				{:else if state.allDeadlines && state.agenda.deadlines.length > BARS_SHOWN}
					<button class="oxs-more" onclick={() => (state.allDeadlines = false)}>Show fewer</button>
				{/if}
			{/if}
		</section>
	{/if}

	{#each state.agenda.days as day (day.day)}
		<section class="oxs-section" aria-label={dayTitle(day.day)}>
			<h4 class="oxs-heading" class:is-today={day.day === state.today}>{dayTitle(day.day)}</h4>
			{#each day.items as item (item.key)}
				<div
					class="oxs-item"
					class:is-selected={item.deadline !== null && state.selected === item.path}
					style:--oxs-color={item.color}
					role="button"
					tabindex="0"
					onclick={(e) => open(item.path, e)}
					onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(item.path, e))}
				>
					<span class="oxs-dot"></span>
					<span class="oxs-time">{startText(item.occurrence, day.day)}</span>
					<span class="oxs-title">{#if item.deadline}<span class="oxs-flag" aria-hidden="true">⚑</span>{/if}{item.title}</span>
					{#if item.deadline}{@render countdown(item.deadline)}{/if}
				</div>
			{:else}
				<div class="oxs-empty">Nothing today</div>
			{/each}
		</section>
	{/each}
</div>

<style>
	.oxs-root {
		padding: var(--size-4-2) var(--size-4-3);
		font-size: var(--font-ui-small);
	}
	.oxs-source {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		margin-bottom: var(--size-4-3);
	}
	.oxs-source-label {
		flex: none;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxs-source select {
		flex: 1;
		min-width: 0;
	}
	.oxs-problem {
		margin-bottom: var(--size-4-3);
		color: var(--text-warning);
		font-size: var(--font-ui-smaller);
	}
	.oxs-section {
		margin-bottom: var(--size-4-4);
	}
	.oxs-heading {
		margin: 0 0 var(--size-4-1);
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-semibold);
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.oxs-heading.is-today {
		color: var(--text-accent);
	}
	.oxs-bar,
	.oxs-item,
	.oxs-ring {
		border-radius: var(--radius-s);
		cursor: var(--cursor);
		outline: none;
	}
	.oxs-bar:hover,
	.oxs-item:hover,
	.oxs-ring:hover {
		background: var(--background-modifier-hover);
	}
	.oxs-bar:focus-visible,
	.oxs-item:focus-visible,
	.oxs-ring:focus-visible {
		box-shadow: 0 0 0 2px var(--interactive-accent);
	}
	.is-selected {
		background: var(--background-modifier-active-hover);
	}
	/* Bars: the dot centred on the title and the bar together. */
	.oxs-bar {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: 4px 6px;
	}
	.oxs-bar-body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.oxs-bar-line {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxs-track {
		height: 3px;
		border-radius: 2px;
		background: color-mix(in srgb, var(--text-muted) 25%, transparent);
		overflow: hidden;
	}
	.oxs-fill {
		display: block;
		height: 100%;
	}
	.oxs-dot {
		flex: none;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--oxs-color);
	}
	.oxs-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--text-normal);
	}
	.oxs-flag {
		margin-right: 4px;
		color: var(--oxs-color);
	}
	.oxs-count {
		flex: none;
		font-weight: var(--font-semibold);
		font-variant-numeric: tabular-nums;
	}
	/* Overdue keeps the note's colour; this solid pill alone says it's late. */
	.oxs-late {
		flex: none;
		padding: 0 6px;
		border-radius: 8px;
		line-height: 16px;
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-semibold);
		background: #ff4d5e;
		color: #ffffff;
	}
	.oxs-more {
		all: unset;
		display: block;
		padding: 2px 6px;
		margin-left: 14px;
		font-size: var(--font-ui-smaller);
		color: var(--text-muted);
		cursor: var(--cursor);
		border-radius: var(--radius-s);
	}
	.oxs-more:focus-visible {
		box-shadow: 0 0 0 2px var(--interactive-accent);
	}
	.oxs-more:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}
	/* Rings: all in one row, scrolling sideways when they don't fit. */
	.oxs-rings {
		display: flex;
		gap: var(--size-4-2);
		overflow-x: auto;
		padding-bottom: 2px;
	}
	.oxs-ring {
		flex: none;
		width: 64px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 4px 2px;
		text-align: center;
	}
	.oxs-ring-track {
		fill: none;
		stroke: color-mix(in srgb, var(--text-muted) 25%, transparent);
		stroke-width: 3.5;
	}
	.oxs-ring-arc {
		fill: none;
		stroke-width: 3.5;
		stroke-linecap: round;
		transform: rotate(-90deg);
		transform-origin: 18px 18px;
	}
	.oxs-ring-title {
		max-width: 100%;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: var(--font-ui-smaller);
		color: var(--text-normal);
	}
	.oxs-item {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: 3px 6px;
	}
	.oxs-time {
		flex: none;
		min-width: 4.2em;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.oxs-empty {
		padding: 3px 6px;
		color: var(--text-faint);
	}
</style>
