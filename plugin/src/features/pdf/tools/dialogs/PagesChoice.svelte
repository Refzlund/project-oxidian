<!--
	"Which pages": all, odd, even, or a typed list (`1-3, 5, 8-`), as a setting row.
-->
<script lang="ts">
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import { pageChoiceOptions, type PagesField } from '../forms.svelte'

	interface Props {
		field: PagesField
		name?: string
	}

	let { field, name = 'Pages' }: Props = $props()
</script>

<SettingItem {name} description={field.choice === 'list' ? 'Pages and ranges, like 1-3, 5, 8- (to the end).' : undefined}>
	{#if field.choice === 'list'}
		<TextInput label="Pages" value={field.list} placeholder="1-3, 5" onchange={(value) => (field.list = value)} />
	{/if}
	<Dropdown label={name} value={field.choice} options={pageChoiceOptions} onchange={(value) => (field.choice = value)} />
</SettingItem>
{#if field.read.error !== undefined}
	<p class="oxidian-pdf-tool-error">{field.read.error}</p>
{/if}
