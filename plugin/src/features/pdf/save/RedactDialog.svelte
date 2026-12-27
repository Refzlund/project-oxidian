<!--
	*Redact every match*: words or a pattern, the matches counted by page as it is typed, and Mark. Draws and
	wires only; the search and the marks are `redact-dialog.svelte.ts`.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte'
	import Dropdown from '../../../ui/Dropdown.svelte'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import TextInput from '../../../ui/TextInput.svelte'
	import Toggle from '../../../ui/Toggle.svelte'
	import type { RedactDialogModel } from './redact-dialog.svelte'

	interface Props {
		model: RedactDialogModel
		cancel: () => void
	}

	let { model, cancel }: Props = $props()

	onMount(() => void model.load())
	onDestroy(() => model.dispose())

	const search = $derived(model.search)
</script>

<div class="oxidian-pdf-redact">
	<p>Marks every match for redaction. Your PDF is unchanged: the marks are applied only in a redacted copy.</p>
	<SettingItem name="Find" description={search.mode === 'words' ? 'Words, as Find searches them: without case, across line breaks.' : 'A pattern, such as \\d{4}-\\d{4}-\\d{4} for an account number.'}>
		<Dropdown
			label="Find"
			value={search.mode}
			options={[
				{ value: 'words', label: 'Words' },
				{ value: 'pattern', label: 'Pattern' }
			]}
			onchange={(mode) => model.set({ mode })}
		/>
		<TextInput label="Search for" value={search.query} placeholder={search.mode === 'words' ? 'Jane Doe' : '\\d{4}-\\d{4}'} onchange={(query) => model.set({ query })} />
	</SettingItem>
	{#if search.mode === 'pattern'}
		<SettingItem name="Ignore case" description="Letters match whatever their case.">
			<Toggle checked={search.ignoreCase} label="Ignore case" onchange={(ignoreCase) => model.set({ ignoreCase })} />
		</SettingItem>
	{/if}
	<SettingItem name="Box colour" description="What covers each match in the redacted copy.">
		<input type="color" aria-label="Box colour" value={model.color} oninput={(event) => (model.color = event.currentTarget.value)} />
	</SettingItem>
	<SettingItem name="Label" description="Drawn in each box in the redacted copy. Leave empty for plain boxes.">
		<TextInput label="Label" value={model.label} placeholder="Redacted" onchange={(label) => (model.label = label)} />
	</SettingItem>
	<p class="oxidian-pdf-redact-preview" aria-live="polite">{model.problem ?? (search.query.trim() ? model.preview : '')}</p>
	{#if model.unsure}
		<p class="oxidian-pdf-redact-unsure" role="note">{model.unsure}</p>
	{/if}
	<div class="modal-button-container">
		<button onclick={cancel}>Cancel</button>
		<button class="mod-cta mod-warning" onclick={() => void model.mark()} disabled={!!model.blocked}>
			Mark {model.result.matches.length || ''}
			{model.result.matches.length === 1 ? 'match' : 'matches'}
		</button>
	</div>
</div>

<style>
	.oxidian-pdf-redact-preview {
		min-height: 1.5em;
		color: var(--text-muted);
		user-select: text;
	}

	.oxidian-pdf-redact-unsure {
		color: var(--text-warning);
		user-select: text;
	}
</style>
