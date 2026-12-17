<!--
	Settings · Calendar: this phone's own choices (the week's first day, the clock), then the defaults for
	events whose notes don't say (reminders, colour, colour-by property), kept in the vault's Calendars note so
	Obsidian and this phone use the same ones.
-->
<script lang="ts">
	import { defaultRemindersFor, formatReminder } from '@oxidian/calendar'
	import { localeClock } from '#lib/calendar/format.ts'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import type { Prefs } from '#lib/native/contract.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { savePrefs } from '#lib/settings/actions.ts'
	import DefaultRemindersSheet from '#lib/settings/DefaultRemindersSheet.svelte'
	import { defaultsCommand, defaultsOf, swatchesFor, type CalendarDefaults } from '#lib/settings/defaults.ts'
	import LineField from '#lib/settings/ui/LineField.svelte'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import { app } from '#lib/state.svelte.ts'

	/** Which choice sheet is open, if any. */
	let choosing = $state<'week' | 'clock' | null>(null)
	let editingReminders = $state(false)

	const WEEK_STARTS = [
		{ value: 1 as const, label: 'Monday' },
		{ value: 7 as const, label: 'Sunday' }
	]
	const CLOCKS = $derived([
		{ value: 'auto' as const, label: `Phone’s setting (${localeClock() === '24h' ? '24-hour' : '12-hour'})` },
		{ value: '24h' as const, label: '24-hour' },
		{ value: '12h' as const, label: '12-hour' }
	])

	async function choose(prefs: Partial<Prefs>) {
		choosing = null
		await savePrefs(prefs)
	}

	const defaults = $derived(defaultsOf(app.settings))
	/** The colour-by property as typed; saved when the field is left. */
	let colorBy = $state('')
	// → GOTCHA: follow the saved TEXT, not `defaults`: that object is new on every sync, and following it wiped
	//   what was being typed whenever a change came in from another device.
	const savedColorBy = $derived(defaults.colorBy ?? '')
	$effect(() => {
		colorBy = savedColorBy
	})

	/**
	 * @description Writes the defaults into the Calendars note, guarded by what this phone last saw of it.
	 * → REPORT: a refusal is said in a notice; the page then shows the note's values again.
	 */
	async function saveDefaults(changes: Partial<CalendarDefaults>) {
		const fileId = app.calendarsFileId
		if (!fileId) {
			notices.show('This vault has no Calendars note yet. Open Obsidian’s calendar settings once to create it.', { tone: 'error' })
			return
		}
		const result = await app.send(defaultsCommand(fileId, { ...defaults, ...changes }, app.snapshot.calendars))
		if (result.ok) notices.show('Saved')
		else notices.show(result.error === 'changed' ? 'The defaults were changed on another device. They’re up to date now; make your change again.' : commandErrorText(result.error), { tone: 'error' })
	}

	/** A kind's default reminders in words. */
	const remindersText = (allDay: boolean) => defaultRemindersFor(app.settings.defaultReminders, allDay).map(formatReminder).join(', ') || 'None'
</script>

<SettingsPage title="Calendar">
	<SettingsGroup title="On this phone">
		<SettingRow icon="week" label="Week starts on" detail={app.prefs.weekStart === 7 ? 'Sunday' : 'Monday'} tone="value" onclick={() => (choosing = 'week')} />
		<SettingRow icon="clock" label="Clock" detail={CLOCKS.find((c) => c.value === app.prefs.clock)?.label} tone="value" onclick={() => (choosing = 'clock')} />
	</SettingsGroup>

	<SettingsGroup
		title="Defaults for events"
		intro="Used when an event’s note doesn’t say. Shared with Obsidian."
		footer={app.calendarsFileId ? null : 'This vault has no Calendars note yet, so these are the built-in defaults. Obsidian creates the note when you open its calendar settings.'}
	>
		<SettingRow icon="bell" label="Reminders" detail={remindersText(false)} onclick={() => (editingReminders = true)} />
		<SettingRow icon="bell" label="All-day reminders" detail={remindersText(true)} onclick={() => (editingReminders = true)} />
		<SettingRow label="Colour">
			<div class="swatches" role="radiogroup" aria-label="Default colour">
				{#each swatchesFor(defaults.color) as colour (colour)}
					{@const chosen = colour.toLowerCase() === defaults.color.toLowerCase()}
					<button type="button" class="swatch" class:chosen role="radio" aria-checked={chosen} aria-label="Colour {colour}" style:background={colour} onclick={() => chosen || void saveDefaults({ color: colour })}></button>
				{/each}
			</div>
		</SettingRow>
		<LineField label="Colour by" placeholder="Project" bind:value={colorBy} hint="A property: each of its values gets its own colour." onchange={(value) => void saveDefaults({ colorBy: value.trim() || null })} />
	</SettingsGroup>
</SettingsPage>

<DefaultRemindersSheet
	open={editingReminders}
	{defaults}
	onsave={(reminders) => {
		editingReminders = false
		void saveDefaults(reminders)
	}}
	onclose={() => (editingReminders = false)}
/>

<ChoiceSheet
	open={choosing === 'week'}
	title="Week starts on"
	choices={WEEK_STARTS.map((c) => ({ ...c, selected: app.prefs.weekStart === c.value }))}
	onpick={(weekStart) => void choose({ weekStart })}
	onclose={() => (choosing = null)}
/>

<ChoiceSheet
	open={choosing === 'clock'}
	title="Clock"
	choices={CLOCKS.map((c) => ({ ...c, selected: app.prefs.clock === c.value }))}
	onpick={(clock) => void choose({ clock })}
	onclose={() => (choosing = null)}
/>

<style>
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.swatch {
		width: 38px;
		height: 38px;
		border: none;
		border-radius: 50%;
		cursor: pointer;
	}
	/* A ring in the page's colour around the chosen one, with a gap, so it shows on any swatch. */
	.swatch.chosen {
		box-shadow:
			0 0 0 3px var(--surface),
			0 0 0 5px var(--on-bg);
	}
</style>
