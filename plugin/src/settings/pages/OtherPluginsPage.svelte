<script lang="ts">
	import SettingItem from '../../ui/SettingItem.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The Other plugins page: what Oxidian adds to other plugins. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const integrations = $derived(settings.data.integrations)
</script>

<SettingItem
	name="Notebook Navigator"
	description={'Notes get the first {{…|}} image as their thumbnail, and preview text shows {{…}} values instead of the raw references. A PDF and its annotation notes show as one row, the PDF marked with a highlighter. This hooks into Notebook Navigator\'s internals, so a Notebook Navigator update may stop it working.'}
>
	<Toggle
		label="Notebook Navigator"
		checked={integrations.notebookNavigator}
		onchange={(v) => {
			settings.data.integrations.notebookNavigator = v
			settings.changed()
		}}
	/>
</SettingItem>

<SettingItem
	name="Bases: cssclasses"
	description="A base can have cssclasses, as a note can, so a CSS snippet can style that one base. Write them at the top of the .base file to style every view, or in one view to style only that view. They apply in the base's own tab and wherever it is embedded. This hooks into Obsidian's internals, so an Obsidian update may stop it working."
>
	<Toggle
		label="Bases: cssclasses"
		checked={integrations.basesCssClasses}
		onchange={(v) => {
			settings.data.integrations.basesCssClasses = v
			settings.changed()
		}}
	/>
</SettingItem>
