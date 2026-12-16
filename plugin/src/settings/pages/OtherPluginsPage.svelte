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
