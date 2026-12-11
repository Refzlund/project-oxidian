<!--
	@component
	Edits the Calendars note's defaults: the reminders of events whose notes set none (timed and all-day
	apart), the default colour, and the property events are coloured by. The caller writes them
	(`defaultsCommand`); an old `Calendars:` list in the note is left alone.
-->
<script lang="ts">
	import { BUILT_IN_DEFAULTS, formatReminder, parseReminder, REMINDER_CHOICES, type Reminder } from '@oxidian/calendar'
	import Button from '../components/Button.svelte'
	import Field from '../components/Field.svelte'
	import IconButton from '../components/IconButton.svelte'
	import Sheet from '../components/Sheet.svelte'
	import type { CalendarDefaults } from './defaults'

	interface Props {
		open: boolean
		/** The defaults as the note holds them now. */
		defaults: CalendarDefaults
		onsave: (defaults: CalendarDefaults) => void
		onclose: () => void
	}

	let { open, defaults, onsave, onclose }: Props = $props()

	const COLORS = ['#4f6bed', '#2e7d32', '#e8710a', '#d81b60', '#8e24aa', '#00897b', '#f4511e', '#3949ab', '#7cb342', '#616161']

	/** One kind's list as the sheet edits it: words, or null for the built-in defaults. */
	let timed = $state<string[] | null>(null)
	let allDay = $state<string[] | null>(null)
	let color = $state(COLORS[0])
	let colorBy = $state('')

	$effect(() => {
		if (!open) return
		timed = defaults.timed?.map(formatReminder) ?? null
		allDay = defaults.allDay?.map(formatReminder) ?? null
		color = defaults.color
		colorBy = defaults.colorBy ?? ''
	})

	/** The swatches, with the note's colour first when it isn't one of them. */
	const swatches = $derived(COLORS.includes(defaults.color) ? COLORS : [defaults.color, ...COLORS])

	const toReminders = (words: string[] | null): Reminder[] | null => (words === null ? null : words.map((w) => parseReminder(w)).filter((r): r is Reminder => !!r && r !== 'none'))

	function save() {
		onsave({ timed: toReminders(timed), allDay: toReminders(allDay), color, colorBy: colorBy.trim() || null })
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

<Sheet {open} title="Event defaults" {onclose}>
	<div class="form">
		<p class="muted">For events whose notes don’t say. Kept in the vault’s Calendars note, so Obsidian and this phone use the same ones.</p>
		{@render reminderList('Reminders', timed, BUILT_IN_DEFAULTS.timed.map(formatReminder).join(', '), REMINDER_CHOICES.timed, (next) => (timed = next))}
		{@render reminderList('All-day reminders', allDay, BUILT_IN_DEFAULTS.allDay.map(formatReminder).join(', '), REMINDER_CHOICES.allDay, (next) => (allDay = next))}
		<h3>Colour</h3>
		<div class="colors" role="radiogroup" aria-label="Default colour">
			{#each swatches as c (c)}
				<button type="button" role="radio" aria-checked={color === c} aria-label="Colour {c}" style:background={c} onclick={() => (color = c)}></button>
			{/each}
		</div>
		<Field label="Colour by" bind:value={colorBy} placeholder="Project" hint="A property, such as Project or Calendar: each of its values gets a colour of its own. Empty: every event takes the colour above, unless its note sets Color." />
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
	.colors {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.colors button {
		width: 40px;
		height: 40px;
		border-radius: 50%;
		border: 3px solid transparent;
		cursor: pointer;
	}
	.colors button[aria-checked='true'] {
		border-color: var(--on-bg);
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
