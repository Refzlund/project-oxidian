<script lang="ts">
	import { conversionsListed, switchConversion, timesConversion } from '../../features/maths-editor/conversions'
	import type { TypedTimesSign } from '../../features/math/notation-symbols'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The maths editor's typing conversions, each of which can be turned off, what `*` becomes, and the size of a typed fraction (Maths editor in notes → Typing maths). */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const off = $derived(settings.data.math.conversionsOff)
	const choices = $derived(conversionsListed(settings.data.math.timesSign))

	/** The times signs `*` may become, as the dropdown lists them. */
	const timesChoices: readonly { value: TypedTimesSign; label: string }[] = [
		{ value: 'dot', label: '· (dot)' },
		{ value: 'cross', label: '× (cross)' }
	]

	function setConversion(id: string, on: boolean) {
		settings.data.math.conversionsOff = switchConversion(settings.data.math.conversionsOff, id, on)
		settings.changed()
	}

	function setTimesSign(sign: TypedTimesSign) {
		settings.data.math.timesSign = sign
		settings.changed()
	}

	function setFullSizeFractions(on: boolean) {
		settings.data.math.fullSizeFractions = on
		settings.changed()
	}
</script>

<SettingItem
	name="Typing conversions"
	description="In a maths field, what you type turns into maths as you go. Untick one to type it as it is. Takes effect in the next field you open."
/>
<div class="oxidian-conversion-choices">
	{#each choices as choice (choice.id)}
		<label>
			<input type="checkbox" checked={!off.includes(choice.id)} onchange={(event) => setConversion(choice.id, event.currentTarget.checked)} />
			<code>{choice.typed}</code>
			<span>→ {choice.becomes}</span>
		</label>
	{/each}
</div>

{#if !off.includes(timesConversion)}
	<SettingItem
		name="Times sign"
		description="What * becomes in a maths field. In an empty power (z^*), * stays as it is. Takes effect in the next field you open."
	>
		<Dropdown label="Times sign" options={timesChoices} value={settings.data.math.timesSign} onchange={setTimesSign} />
	</SettingItem>
{/if}

<SettingItem
	name="Full-size fractions"
	description="A fraction you make in a maths field, by typing / or with the palette's Fraction, is written \dfrac: as big in a line of text as in a maths block. Off: \frac, which a line of text draws smaller. In a power, a root's index or a spreadsheet cell it is \frac either way. On the phone's maths keyboard the Fraction key follows this but can't tell a power apart, and the ÷ key always writes \frac. Takes effect in the next field you open."
>
	<Toggle label="Full-size fractions" checked={settings.data.math.fullSizeFractions} onchange={setFullSizeFractions} />
</SettingItem>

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
