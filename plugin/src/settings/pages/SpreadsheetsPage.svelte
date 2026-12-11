<script lang="ts">
	import SettingItem from '../../ui/SettingItem.svelte'
	import Slider from '../../ui/Slider.svelte'
	import TextArea from '../../ui/TextArea.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { SpreadsheetsSettings } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'
	import HideStatusBarSetting from './HideStatusBarSetting.svelte'

	/** The Spreadsheets page. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const spreadsheets = $derived(settings.data.spreadsheets)

	function setSpreadsheets<K extends keyof SpreadsheetsSettings>(key: K, value: SpreadsheetsSettings[K]) {
		settings.data.spreadsheets[key] = value
		settings.changed()
	}
</script>

<SettingItem name="Spreadsheets" heading>
	<Toggle label="Enable spreadsheets" checked={spreadsheets.enabled} onchange={(v) => setSpreadsheets('enabled', v)} />
</SettingItem>

{#if spreadsheets.enabled}
	<SettingItem
		name="How it works"
		description={"Spreadsheets are notes: New spreadsheet (ribbon, command palette or a folder's menu) makes a note that opens as a spreadsheet, with its own properties. Formulas work as in Google Sheets. A cell like $total =SUM(A1:A6) names its value for other notes ({{Budget$total}}), and {{Budget:A6}} or {{Budget:A1:C4}} shows cells anywhere. ![[Budget]] shows the sheet in another note, ![[Budget#A1:C8]] part of it, and double-clicking edits it right there. =SUM(…) and the other functions also work in any note, and Insert chart draws charts in sheets, notes and drawings."}
	/>

	<SettingItem name="Folder for new spreadsheets" description="Leave empty to use Obsidian's folder for new notes.">
		<TextInput label="Folder for new spreadsheets" placeholder="Spreadsheets" value={spreadsheets.folder} onchange={(v) => setSpreadsheets('folder', v)} />
	</SettingItem>

	<SettingItem name="Rows shown in embeds" description="An embedded spreadsheet taller than this scrolls.">
		<Slider label="Rows shown in embeds" min={3} max={60} step={1} value={spreadsheets.embedRows} onchange={(v) => setSpreadsheets('embedRows', v)} />
	</SettingItem>

	<SettingItem
		name="Custom fill lists"
		description="Lists the fill handle continues, one per line, entries separated by commas: with Low in a cell, dragging its corner gives Medium, High, Low… Month and day names continue anyway, in Obsidian's language and in English."
	>
		<TextArea label="Custom fill lists" placeholder={'Low, Medium, High\nNorth, East, South, West'} value={spreadsheets.fillLists} onchange={(v) => setSpreadsheets('fillLists', v)} />
	</SettingItem>

	<SettingItem
		name="Suggest Flash Fill while typing"
		description="Typing a second example next to a column of data shows the rest of the column faintly; Enter or Tab fills it in. Ctrl/Cmd+E (Flash Fill) works either way."
	>
		<Toggle label="Suggest Flash Fill while typing" checked={spreadsheets.flashFillPreview} onchange={(v) => setSpreadsheets('flashFillPreview', v)} />
	</SettingItem>
{/if}

<HideStatusBarSetting {settings} />
