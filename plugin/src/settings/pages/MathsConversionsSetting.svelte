<script lang="ts">
	import { conversionChoices, switchConversion } from '../../features/maths-editor/conversions'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The maths editor's typing conversions, each of which can be turned off (Maths editor in notes → Typing maths). */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const off = $derived(settings.data.math.conversionsOff)

	function setConversion(id: string, on: boolean) {
		settings.data.math.conversionsOff = switchConversion(settings.data.math.conversionsOff, id, on)
		settings.changed()
	}
</script>

<SettingItem
	name="Typing conversions"
	description="In a maths field, what you type turns into maths as you go. Untick one to type it as it is. Takes effect in the next field you open."
/>
<div class="oxidian-conversion-choices">
	{#each conversionChoices as choice (choice.id)}
		<label>
			<input type="checkbox" checked={!off.includes(choice.id)} onchange={(event) => setConversion(choice.id, event.currentTarget.checked)} />
			<code>{choice.typed}</code>
			<span>→ {choice.becomes}</span>
		</label>
	{/each}
</div>

<style>
	.oxidian-conversion-choices {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(11em, 1fr));
		gap: var(--size-4-1) var(--size-4-3);
		padding: var(--size-4-2) 0 var(--size-4-4);
	}

	label {
		display: flex;
		align-items: center;
		gap: var(--size-4-1);
	}
</style>
