<!--
	The Reminders panel, opened from the Reminders button in a calendar's Bases toolbar
	(toolbar-buttons.ts). It lists every reminder coming in the next two weeks, from every calendar, as
	the reminder service has planned them; the cogwheel turns to this view's reminder rules
	(@oxidian/calendar views/reminder-rules.ts), each built like a Style: conditions, then the reminders the entries it
	matches get.
-->
<script lang="ts">
	import { addDays, fromInstant } from '@oxidian/calendar'
	import type { App } from 'obsidian'
	import { untrack } from 'svelte'
	import { deviceZone } from '../editor/calendar-host'
	import ReminderAdder from '../editor/ReminderAdder.svelte'
	import { reminderService } from '../reminders'
	import ConditionsEditor from './ConditionsEditor.svelte'
	import { clockText, shortDate } from './format'
	import { icon } from './icon'
	import { newReminderRule, type ReminderRule } from '@oxidian/calendar'

	interface Props {
		app: App
		/** This view's reminder rules, as saved. */
		rules: ReminderRule[]
		/** The properties a condition can compare. */
		properties: { id: string; name: string }[]
		/** Whether times are written 12-hour. */
		hour12: boolean
		/** Whether this view's rules can ring: false for a base written in a note (only `.base` files run). */
		rulesRing: boolean
		/** Saves every rule, in order. */
		onchange: (rules: ReminderRule[]) => void
	}

	let { app, rules: saved, properties, hour12, rulesRing, onchange }: Props = $props()

	/** How far ahead the list looks. */
	const DAYS = 14
	/** How often the open list is read again. */
	const REFRESH_MS = 2000

	let page = $state<'upcoming' | 'rules'>('upcoming')
	// The panel edits its own copy of the rules it opened with, and saves it whole after each change.
	let rules = $state<ReminderRule[]>(untrack(() => structuredClone(saved)))
	const save = () => onchange($state.snapshot(rules) as ReminderRule[])

	const service = reminderService()
	/** Bumped every few seconds: a rule just saved takes a moment to be planned, and time moves on. */
	let tick = $state(0)
	$effect(() => {
		const timer = window.setInterval(() => tick++, REFRESH_MS)
		return () => window.clearInterval(timer)
	})
	const upcoming = $derived.by(() => {
		void tick
		return page === 'upcoming' ? (service?.upcoming(DAYS) ?? []) : []
	})

	/** The reminders grouped by the day they ring on, with that day's heading. */
	const days = $derived.by(() => {
		const zone = deviceZone()
		const today = fromInstant(Date.now(), zone).day
		const groups: { heading: string; items: { key: string; minutes: number; title: string; body: string; path: string; fromRule: boolean }[] }[] = []
		for (const r of upcoming) {
			const when = fromInstant(r.at, zone)
			const heading = when.day === today ? 'Today' : when.day === addDays(today, 1) ? 'Tomorrow' : shortDate(when.day, Number(today.slice(0, 4)))
			let group = groups.at(-1)
			if (group?.heading !== heading) groups.push((group = { heading, items: [] }))
			group.items.push({ key: r.key, minutes: when.minutes, title: r.title, body: r.body, path: r.path, fromRule: !!r.ruleViews })
		}
		return groups
	})

	function open(path: string, e: MouseEvent) {
		const file = app.vault.getFileByPath(path)
		if (file) void app.workspace.getLeaf(e.ctrlKey || e.metaKey).openFile(file)
	}
</script>

<div class="oxc-reminders">
	<div class="oxc-reminders-head">
		{#if page === 'rules'}
			<button class="clickable-icon" aria-label="Back to upcoming reminders" onclick={() => (page = 'upcoming')} {@attach icon('lucide-arrow-left')}></button>
			<span class="oxc-reminders-title">Reminder rules</span>
		{:else}
			<span class="oxc-reminders-title">Upcoming reminders</span>
			<button class="clickable-icon" aria-label="Reminder rules" title="Reminder rules" onclick={() => (page = 'rules')} {@attach icon('lucide-settings')}></button>
		{/if}
	</div>

	{#if page === 'upcoming'}
		{#if !days.length}
			<p class="oxc-reminders-note">No reminders in the next two weeks.</p>
		{/if}
		{#each days as day (day.heading)}
			<div class="oxc-reminders-day">{day.heading}</div>
			<!-- Keyed by the service's own key: one note can ring twice at one moment (two occurrences' reminders). -->
			{#each day.items as item (item.key)}
				<button class="oxc-reminders-item" onclick={(e) => open(item.path, e)}>
					<span class="oxc-reminders-time">{clockText(item.minutes, hour12)}</span>
					<span class="oxc-reminders-what">
						<span class="oxc-reminders-name">{item.title}</span>
						<span class="oxc-reminders-body">{item.body}{item.fromRule ? ' · from a rule' : ''}</span>
					</span>
				</button>
			{/each}
		{/each}
	{:else}
		<p class="oxc-reminders-note">Entries a rule matches get its reminders, besides those their own note rings. Rules reach this calendar's own entries, not those of calendars it brings in.</p>
		{#if !rulesRing}
			<p class="oxc-reminders-note oxc-reminders-warn">This base is written inside a note, so its rules don't ring. Move it into a .base file for them to ring.</p>
		{/if}
		{#each rules as rule, r (r)}
			<section class="oxc-reminders-rule">
				<div class="oxc-reminders-rule-head">
					<span class="oxc-reminders-title">Rule {r + 1}</span>
					<button
						class="clickable-icon"
						aria-label="Delete rule"
						onclick={() => {
							rules.splice(r, 1)
							save()
						}}
						{@attach icon('lucide-trash-2')}
					></button>
				</div>
				<ConditionsEditor {rule} {properties} onchange={save} />
				<div class="oxc-reminders-then">
					{#each rule.reminders as reminder, i (i)}
						<div class="oxc-reminders-chip">
							<span {@attach icon('lucide-bell')}></span>{reminder}
							<button
								class="clickable-icon"
								aria-label="Remove reminder"
								onclick={() => {
									rule.reminders.splice(i, 1)
									save()
								}}
								{@attach icon('lucide-x')}
							></button>
						</div>
					{/each}
					<ReminderAdder
						items={rule.reminders}
						allDay={true}
						onchange={(items) => {
							rule.reminders = items.filter((item) => item.toLowerCase() !== 'none')
							save()
						}}
					/>
				</div>
			</section>
		{/each}
		<button
			class="oxc-reminders-add"
			onclick={() => {
				rules.push(newReminderRule())
				save()
			}}><span {@attach icon('lucide-plus')}></span>Add rule</button
		>
	{/if}

	<p class="oxc-reminders-note oxc-reminders-foot">
		{#if service && !service.rulesRun()}
			This version of Obsidian can't run calendars for their rules, so rule reminders don't ring.
		{:else}
			Rule reminders ring in Obsidian while it runs. The phone app rings them too for the calendar it shows and those that one brings in.
		{/if}
	</p>
</div>

<style>
	.oxc-reminders {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-reminders-head,
	.oxc-reminders-rule-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--size-4-2);
	}
	.oxc-reminders-title {
		flex: 1;
		font-weight: var(--font-semibold);
	}
	.oxc-reminders-note {
		margin: 0;
		color: var(--text-muted);
	}
	.oxc-reminders-warn {
		color: var(--text-warning);
	}
	.oxc-reminders-foot {
		padding-top: var(--size-4-2);
		border-top: 1px solid var(--background-modifier-border);
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
	}
	.oxc-reminders-day {
		margin-top: var(--size-4-1);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-semibold);
		text-transform: uppercase;
	}
	.oxc-reminders-item {
		display: flex;
		align-items: flex-start;
		gap: var(--size-4-3);
		height: auto;
		padding: var(--size-4-1) var(--size-4-2);
		background: none;
		box-shadow: none;
		text-align: left;
		justify-content: flex-start;
		white-space: normal;
	}
	.oxc-reminders-item:hover {
		background: var(--background-modifier-hover);
	}
	.oxc-reminders-time {
		flex: none;
		width: 4.5em;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.oxc-reminders-what {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.oxc-reminders-name {
		color: var(--text-normal);
		overflow-wrap: anywhere;
	}
	.oxc-reminders-body {
		color: var(--text-faint);
	}
	.oxc-reminders-rule {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		padding: var(--size-4-2);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		background: var(--background-secondary);
	}
	.oxc-reminders-then {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
		padding-top: var(--size-4-2);
		border-top: 1px solid var(--background-modifier-border);
	}
	.oxc-reminders-chip {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		--icon-size: var(--icon-xs);
	}
	.oxc-reminders-chip button {
		margin-left: auto;
	}
	.oxc-reminders-add {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		background: none;
		box-shadow: none;
		color: var(--text-muted);
		--icon-size: var(--icon-xs);
	}
	.oxc-reminders-add:hover {
		color: var(--text-normal);
	}
</style>
