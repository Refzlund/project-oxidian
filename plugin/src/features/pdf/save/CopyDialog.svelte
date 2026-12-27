<!--
	*Save a copy*, *Save a redacted copy* and *Print*: the choices in Obsidian's setting rows, then what
	came of it (the checks that passed, notes on what wasn't written as it is). Draws and wires only; the
	state and the work are `copy-dialog.svelte.ts`.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte'
	import Dropdown from '../../../ui/Dropdown.svelte'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import TextInput from '../../../ui/TextInput.svelte'
	import Toggle from '../../../ui/Toggle.svelte'
	import { saysLook } from '../core/left-out'
	import { pagesInWords } from '../core/link'
	import { includeRows } from './copy-choices'
	import type { CopyDialogModel } from './copy-dialog.svelte'

	interface Props {
		model: CopyDialogModel
		cancel: () => void
	}

	let { model, cancel }: Props = $props()

	onMount(() => void model.load())
	onDestroy(() => model.dispose())

	const choices = $derived(model.choices)
	const protection = $derived(model.protection)
	const action = $derived(model.kind === 'print' ? 'Print' : 'Save')
	const rows = $derived(includeRows(model.kind))

	/** Puts the keyboard on the answer that saves nothing unasked. */
	const focus = (button: HTMLButtonElement) => button.focus()
</script>

<!-- (A held Enter presses nothing: what it was held for may have given way to a question.) -->
<svelte:window onkeydowncapture={(event) => event.repeat && event.key === 'Enter' && event.preventDefault()} />

<div class="oxidian-pdf-copy">
	{#if model.phase === 'done' && model.outcome}
		{@const outcome = model.outcome}
		{#if outcome.path}
			{#each outcome.toRead as note (note)}
				<p class="mod-warning">{note}</p>
			{/each}
		{/if}
		{#if outcome.path}
			<p>Saved <strong>{outcome.path}</strong>.</p>
		{:else}
			<p class="mod-warning">The redacted copy failed its check, so nothing was written. Your PDF is unchanged.</p>
		{/if}
		{#if outcome.passed.length}
			<SettingItem name="Checked" heading />
			<ul class="oxidian-pdf-copy-list">
				{#each outcome.passed as title (title)}
					<li>✓ {title}</li>
				{/each}
			</ul>
		{/if}
		{#each outcome.failed as part (part.title)}
			<SettingItem name={`Failed: ${part.title}`} heading />
			<ul class="oxidian-pdf-copy-list">
				{#each part.problems as problem (problem)}
					<li>{problem}</li>
				{/each}
			</ul>
		{/each}
		{#if outcome.notes.length}
			<SettingItem name="Notes" heading />
			<ul class="oxidian-pdf-copy-list">
				{#each outcome.notes as note (note)}
					<li class={{ 'mod-warning': saysLook(note) }}>{note}</li>
				{/each}
			</ul>
		{/if}
		<div class="modal-button-container">
			<button class="mod-cta" onclick={cancel}>Close</button>
		</div>
	{:else if model.phase === 'elsewhere'}
		<p class="mod-warning">The words you marked also stand unmarked on {pagesInWords(model.elsewhere)}. There they can be read in the copy. No copy is saved yet.</p>
		{#if model.unmarkable}
			<p class="mod-warning">{model.unmarkable}</p>
		{/if}
		<div class="modal-button-container">
			<button onclick={() => void model.saveAsItIs()}>Save as it is</button>
			{#if model.unmarkable}
				<button class="mod-cta" onclick={cancel} {@attach focus}>Cancel</button>
			{:else}
				<button onclick={cancel}>Cancel</button>
				<button class="mod-cta" onclick={() => void model.markElsewhere()} {@attach focus}>Mark them too</button>
			{/if}
		</div>
	{:else}
		{#if model.kind === 'redacted'}
			<p>
				{model.marks}
				{model.marks === 1 ? 'mark is' : 'marks are'} applied in a new copy: the text, drawings and pictures under them are removed, everything
				else that could give them away is stripped, and the copy is checked before it is written. {#if model.moved}Parts of pages you
				moved stay where you put them.{/if} Your PDF is unchanged.
			</p>
		{:else}
			<SettingItem name="What to include" heading />
			{#each rows as row (row.key)}
				<SettingItem name={row.name} description={row.description}>
					<Toggle checked={choices.include[row.key]} label={row.name} onchange={(on) => model.include(row.key, on)} />
				</SettingItem>
			{/each}
			{#if model.kind === 'annotated'}
				<SettingItem name="How" description="Editable annotations can be changed in other PDF readers; flattened ones are drawn into the pages, safest to send and print.">
					<Dropdown
						label="How"
						value={choices.mode}
						options={[
							{ value: 'editable', label: 'Editable annotations' },
							{ value: 'flatten', label: 'Flatten' }
						]}
						onchange={(mode) => (model.choices.mode = mode)}
					/>
				</SettingItem>
				<SettingItem name="Writing outside pages" description="Grow each page to hold what is written beside it, or leave that out.">
					<Dropdown
						label="Writing outside pages"
						value={choices.outside}
						options={[
							{ value: 'grow', label: 'Grow the page' },
							{ value: 'leave', label: 'Leave it out' }
						]}
						onchange={(outside) => (model.choices.outside = outside)}
					/>
				</SettingItem>
			{/if}
			{#if choices.include.covers}
				<SettingItem
					name="Cleared areas"
					description={choices.covers === 'paint' ? 'Painted over in the paper’s colour. The text underneath stays in the file and can be copied out.' : 'Really removed from the copy, which is checked before it is written.'}
				>
					<Dropdown
						label="Cleared areas"
						value={choices.covers}
						options={[
							{ value: 'paint', label: 'Paint them over' },
							{ value: 'redact', label: 'Redact them' }
						]}
						onchange={(covers) => (model.choices.covers = covers)}
					/>
				</SettingItem>
			{/if}
		{/if}
		{#if model.unappliedNote}
			<p class="mod-warning">{model.unappliedNote}</p>
		{/if}
		{#if model.areaNote}
			<p>{model.areaNote}</p>
		{/if}

		{#if protection.encrypted}
			<SettingItem name="Password" heading />
			{#if protection.needsOpenPassword}
				<SettingItem name="Open password" description="The password this PDF opens with.">
					<input type="password" aria-label="Open password" value={choices.password.open} oninput={(event) => (model.choices.password.open = event.currentTarget.value)} />
				</SettingItem>
			{/if}
			{#if model.kind === 'print'}
				{#if protection.printingRefused}
					<SettingItem name="Owner password" description="This PDF’s owner doesn’t allow printing it. Its owner password lifts that.">
						<input type="password" aria-label="Owner password" value={choices.password.owner} oninput={(event) => (model.choices.password.owner = event.currentTarget.value)} />
					</SettingItem>
				{/if}
			{:else}
				<SettingItem name="Protect the copy" description={choices.password.keep ? 'The copy opens with the same password as the original.' : 'The copy opens without a password.'}>
					<Toggle checked={choices.password.keep} label="Protect the copy" onchange={(on) => (model.choices.password.keep = on)} />
				</SettingItem>
				{#if choices.password.keep}
					<SettingItem
						name="Owner password"
						description={protection.needsOpenPassword
							? 'Keeps the original’s limits (printing, copying…). Without it the copy keeps the open password but loses its limits.'
							: 'This PDF opens without a password and only limits what can be done with it. Its limits can only be kept with its owner password; without it, turn protection off.'}
					>
						<input type="password" aria-label="Owner password" value={choices.password.owner} oninput={(event) => (model.choices.password.owner = event.currentTarget.value)} />
					</SettingItem>
				{/if}
			{/if}
		{/if}

		{#if model.kind !== 'print'}
			<SettingItem name="File name" description="Saved next to the original. A number is added when the name is taken.">
				<TextInput label="File name" value={choices.fileName} onchange={(value) => (model.choices.fileName = value)} />
			</SettingItem>
			{#if model.nameNote}
				<p class="mod-warning">{model.nameNote}</p>
			{/if}
		{/if}

		{#if model.error}
			<p class="mod-warning">{model.error}</p>
		{/if}
		<div class="modal-button-container">
			{#if model.blocked && model.phase === 'asking'}
				<span class="oxidian-pdf-copy-why">{model.blocked}</span>
			{/if}
			<button onclick={cancel} disabled={model.phase === 'working'}>Cancel</button>
			<button class="mod-cta" onclick={() => void model.submit()} disabled={!!model.blocked || model.phase !== 'asking'}>
				{model.phase === 'working' ? (model.kind === 'print' ? 'Preparing…' : 'Saving…') : action}
			</button>
		</div>
	{/if}
</div>

<style>
	.oxidian-pdf-copy-list {
		margin: 0 0 var(--size-4-3);
		padding-left: var(--size-4-6);
		user-select: text;
	}

	.oxidian-pdf-copy-why {
		margin-right: auto;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
</style>
