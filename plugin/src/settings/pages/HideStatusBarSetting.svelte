<script lang="ts">
	import SettingItem from '../../ui/SettingItem.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { SettingsStore } from '../settings-store.svelte'

	/** "Hide the status bar", shown on both the drawings and the spreadsheets page: it covers both views. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const drawings = $derived(settings.data.drawings)
</script>

<SettingItem
	name="Hide the status bar"
	description="While a drawing or spreadsheet is on screen, Obsidian's status bar (backlinks, word count) stays hidden, even when you click outside it, so it never covers the drawing's tools or the spreadsheet's tabs. Turn off to always show it."
>
	<Toggle
		label="Hide the status bar"
		checked={drawings.hideStatusBar}
		onchange={(v) => {
			settings.data.drawings.hideStatusBar = v
			settings.changed()
		}}
	/>
</SettingItem>
