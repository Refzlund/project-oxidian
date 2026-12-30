<!--
	Settings → Calendar, the vault-wide part: edits `Calendar/Calendars.md` (creating it when missing). Every
	change writes the note at once; a hand edit to the note, or one arriving through sync, shows here at once.

	→ There are no named calendars: which events a view shows is its base's filter, and colour comes from a
	  note's `Color` or a property ("Colour by"). An old `Calendars:` list in the note is left as it is.
	→ Colours are written without "#" (see the engine's calendars.ts).
	→ Property names: one box per field, the names separated by commas; an empty box removes the
	  field's entry from the note (see calendars-note.ts for how the entries are written).
-->
<script lang="ts">
	import { PROP, type CalendarSettings } from '@oxidian/calendar'
	import { Notice, type App } from 'obsidian'
	import { untrack } from 'svelte'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import { forCommaList } from '../../../shared/property-suggest'
	import { onCalendarsNoteChange, readCalendarsNote, writeCalendarsNote } from './calendars-io'
	import { cleanFolder, namesText, reminderEntries, remindersFromEntries, setDefaultReminders, setNames, SETTINGS_FIELDS } from './calendars-note'
	import ListField from './ListField.svelte'
	import ReminderAdder from './ReminderAdder.svelte'
	import { isReminderText } from './reminder-choices'
	import { holdsWork } from '../../../shared/held-work'

	interface Props {
		app: App
	}

	let { app }: Props = $props()

	let settings = $state<CalendarSettings>(untrack(() => readCalendarsNote(app)))
	let newFolder = $state('')
	$effect(() => holdsWork('a calendar folder being typed', () => newFolder.trim() !== ''))

	$effect(() => onCalendarsNoteChange(app, () => (settings = readCalendarsNote(app))))

	async function save(next: CalendarSettings) {
		settings = next
		try {
			await writeCalendarsNote(app, next)
		} catch (error) {
			// REPORT: the settings tab is the boundary; the note keeps its last good contents.
			console.error('[Oxidian calendar] Could not write the Calendars note', error)
			new Notice(`Could not save the Calendars note: ${error instanceof Error ? error.message : String(error)}`)
		}
	}

	function addFolder() {
		const folder = cleanFolder(newFolder)
		if (!folder && newFolder.trim() !== '/') return
		if (!settings.folders.includes(folder)) void save({ ...settings, folders: [...settings.folders, folder] })
		newFolder = ''
	}

	/** The two default-reminder lists, timed then all-day. */
	const reminderKinds = [
		{ allDay: false, name: 'Default reminders', description: 'For events with a time whose note sets no Reminders.', builtIn: 'Built-in: 10 minutes before' },
		{ allDay: true, name: 'Default all-day reminders', description: 'For all-day events whose note sets no Reminders.', builtIn: 'Built-in: 09:00 on the day' }
	] as const
	const remindersOf = (allDay: boolean) => (allDay ? settings.defaultReminders.allDay : settings.defaultReminders.timed)
</script>

{#each reminderKinds as kind (kind.name)}
	<SettingItem name={kind.name} description={kind.description}>
		<div class="oxc-reminders">
			<ListField
				label={kind.name}
				items={reminderEntries(remindersOf(kind.allDay))}
				valid={isReminderText}
				empty={kind.builtIn}
				onchange={(items) => void save(setDefaultReminders(settings, kind.allDay, remindersFromEntries(items)))}
			>
				{#snippet adder()}
					<ReminderAdder
						items={reminderEntries(remindersOf(kind.allDay))}
						allDay={kind.allDay}
						onchange={(items) => void save(setDefaultReminders(settings, kind.allDay, remindersFromEntries(items)))}
					/>
				{/snippet}
			</ListField>
		</div>
	</SettingItem>
{/each}

<SettingItem name="Default colour" description="The colour of events with no Color of their own and nothing to colour by.">
	<input
		type="color"
		aria-label="Default colour"
		value={settings.defaultColor.length === 7 ? settings.defaultColor : '#4f6bed'}
		onchange={(event) => void save({ ...settings, defaultColor: event.currentTarget.value })}
	/>
</SettingItem>

<SettingItem
	name="Colour by"
	description="A property to colour events by on the phone, in its widgets and in views that don't choose their own: each of its values gets its own colour (for example Project or tags). A note's own Color always wins. Leave empty to use the default colour."
>
	<input
		type="text"
		class="oxc-names"
		aria-label="Property to colour by"
		placeholder="No property"
		value={settings.colorBy ?? ''}
		onchange={(event) => void save({ ...settings, colorBy: event.currentTarget.value.trim() || null })}
		{@attach (input) => void forCommaList(app, input as HTMLInputElement, (text) => void save({ ...settings, colorBy: text.trim() || null }))}
	/>
</SettingItem>

<SettingItem name="Calendar folders" description="Notes with a Start property inside these folders are the calendar's events: they remind, and the phone app gets them.">
	<div class="oxc-folders">
		<ListField label="Calendar folders" items={settings.folders} valid={() => true} onchange={(items) => void save({ ...settings, folders: items.length ? items : ['Calendar'] })}>
			{#snippet adder()}
				<div class="oxc-folder-add">
					<input type="text" placeholder="Folder" aria-label="Add a folder" bind:value={newFolder} onkeydown={(event) => event.key === 'Enter' && addFolder()} />
					<button type="button" onclick={addFolder}>Add</button>
				</div>
			{/snippet}
		</ListField>
	</div>
</SettingItem>

<SettingItem name="Folder for new events" description="Where the event editor and quick add put new event notes.">
	<input
		type="text"
		aria-label="Folder for new events"
		placeholder="Calendar/Entries"
		value={settings.newEventsFolder}
		onchange={(event) => void save({ ...settings, newEventsFolder: cleanFolder(event.currentTarget.value) || 'Calendar/Entries' })}
	/>
</SettingItem>

<SettingItem name="Folder for handwriting" description="Where Write on calendar keeps one note per day with writing.">
	<input
		type="text"
		aria-label="Folder for handwriting"
		placeholder="Calendar/Ink"
		value={settings.inkFolder}
		onchange={(event) => void save({ ...settings, inkFolder: cleanFolder(event.currentTarget.value) || 'Calendar/Ink' })}
	/>
</SettingItem>

<SettingItem
	name="Property names"
	heading
	description="Which properties each field is read from, first one a note has wins: for example Start, Start Date. Separate names with commas. An edit goes to the property the note already uses; a new event uses the first name. The standard name is always read last. Each base view can change these for itself under Properties. Saved in Calendar/Calendars.md, so the phone app and reminders use them too."
/>

{#each SETTINGS_FIELDS as field (field)}
	<SettingItem name={PROP[field]}>
		<input
			type="text"
			class="oxc-names"
			aria-label={`Properties ${PROP[field]} is read from`}
			placeholder={PROP[field]}
			value={namesText(settings, field)}
			onchange={(event) => void save(setNames(settings, field, event.currentTarget.value))}
			{@attach (input) => void forCommaList(app, input as HTMLInputElement, (text) => void save(setNames(settings, field, text)))}
		/>
	</SettingItem>
{/each}

<style>
	.oxc-names {
		min-width: 14em;
	}
	.oxc-reminders {
		min-width: 14em;
	}
	.oxc-folders {
		min-width: 14em;
	}
	.oxc-folder-add {
		display: flex;
		gap: var(--size-4-1);
	}
	.oxc-folder-add input {
		flex: 1;
		min-width: 0;
	}
</style>
