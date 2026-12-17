<!--
	@component
	Edits the Calendars note's default reminders: those of events whose notes set none, timed and all-day
	apart. The caller writes them with the note's other defaults (`defaultsCommand`); an old `Calendars:` list
	in the note is left alone. The default colour and colour-by property are set on the Calendar page itself.
-->
<script lang="ts">
	import { BUILT_IN_DEFAULTS, formatReminder, parseReminder, REMINDER_CHOICES, type Reminder } from '@oxidian/calendar'
	import Button from '../components/Button.svelte'
	import IconButton from '../components/IconButton.svelte'
	import Sheet from '../components/Sheet.svelte'
	import type { CalendarDefaults } from './defaults'

	/** The part of the defaults this sheet edits. */
	type DefaultReminders = Pick<CalendarDefaults, 'timed' | 'allDay'>

	interface Props {
		open: boolean
		/** The reminders as the note holds them now. */
		defaults: DefaultReminders
		onsave: (reminders: DefaultReminders) => void
		onclose: () => void
	}

	let { open, defaults, onsave, onclose }: Props = $props()

	/** One kind's list as the sheet edits it: words, or null for the built-in defaults. */
	let timed = $state<string[] | null>(null)
	let allDay = $state<string[] | null>(null)

	$effect(() => {
		if (!open) return
		timed = defaults.timed?.map(formatReminder) ?? null
		allDay = defaults.allDay?.map(formatReminder) ?? null
	})

	const toReminders = (words: string[] | null): Reminder[] | null => (words === null ? null : words.map((w) => parseReminder(w)).filter((r): r is Reminder => !!r && r !== 'none'))

	function save() {
		onsave({ timed: toReminders(timed), allDay: toReminders(allDay) })
	}
</script>

{#snippet reminderList(title: string, list: string[] | null, builtIn: string, choices: readonly string[], set: (next: string[] | null) => void)}
	<h3>{title}</h3>
	{#if list === null}
		<p class="muted">Built-in: {builtIn}.</p>
		<Button variant="text" onclick={() => set([])}>Choose them</Button>
	{:else}
		{#each list as r (r)}
			<div class="reminder">
				<span>{r}</span>
				<IconButton icon="close" label="Remove {r}" onclick={() => set(list.filter((x) => x !== r))} />
			</div>
		{:else}
			<p class="muted">None: these events don’t remind unless their note says so.</p>
		{/each}
		<div class="add">
			<select aria-label="{title}: reminder to add" onchange={(e) => {
				const value = e.currentTarget.value
				e.currentTarget.value = ''
				if (value && !list.includes(value)) set([...list, value])
			}}>
				<option value="">Add a reminder…</option>
				{#each choices as c (c)}<option value={c}>{c}</option>{/each}
			</select>
		</div>
		<Button variant="text" onclick={() => set(null)}>Use the built-in defaults</Button>
	{/if}
{/snippet}

<Sheet {open} title="Default reminders" {onclose}>
	<div class="form">
		<p class="muted">For events whose notes don’t say. Shared with Obsidian.</p>
		{@render reminderList('Reminders', timed, BUILT_IN_DEFAULTS.timed.map(formatReminder).join(', '), REMINDER_CHOICES.timed, (next) => (timed = next))}
		{@render reminderList('All-day reminders', allDay, BUILT_IN_DEFAULTS.allDay.map(formatReminder).join(', '), REMINDER_CHOICES.allDay, (next) => (allDay = next))}
	</div>
	{#snippet actions()}
		<Button variant="text" onclick={onclose}>Cancel</Button>
		<Button onclick={save}>Save</Button>
	{/snippet}
</Sheet>

<style>
	.form {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 0 16px 8px;
	}
	h3 {
		margin: 8px 0 0;
		font-size: 15px;
	}
	.muted {
		margin: 0;
		color: var(--muted);
		font-size: 14px;
	}
	.reminder {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.add {
		display: flex;
		gap: 8px;
	}
	select {
		flex: 1;
		min-height: 44px;
		padding: 0 10px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
	}
</style>
