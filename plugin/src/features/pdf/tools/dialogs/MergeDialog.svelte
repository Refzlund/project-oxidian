<!--
	*Merge*: PDFs in the order chosen, a page range for each, and the merged file's name. Annotations come
	along, renumbered; the merged outline has an entry per file. Optionally the originals go to the trash
	and links to their pages point at the merged file.
-->
<script lang="ts">
	import type { App, TFile } from 'obsidian'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { mergeAction } from '../actions'
	import { MergeForm } from '../forms.svelte'
	import { askPassword, pickPdf } from '../pick'
	import { loadUnlocked, ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		inputs: InputPdf[]
		finish: (done: true | null) => void
	}

	let { app, inputs, finish }: Props = $props()

	const form = new MergeForm()
	// svelte-ignore state_referenced_locally
	for (const input of inputs) form.add(input)
	const run = new ToolRun()

	const protectedOne = $derived(form.entries.find((entry) => entry.input.encryption.encrypted))
	const notes = $derived([
		...(form.entries.length < 2 ? ['Add at least one more PDF to merge.'] : []),
		...(protectedOne ? [`The merged PDF is protected with ${protectedOne.input.file.name}’s password.`] : []),
		...(form.retire ? ['The originals go to the trash after merging, and links to their pages point at the merged PDF.'] : [])
	])

	/** Adds PDFs from the vault, one pick at a time. */
	async function addFile() {
		await run.run('adding a PDF to merge', async () => {
			const file: TFile | null = await pickPdf(app, 'Pick a PDF to add')
			if (!file) return
			const input = await loadUnlocked(app, file, (name, wrong) => askPassword(app, name, wrong))
			if (input) form.add(input)
		})
	}

	async function merge() {
		const read = form.read
		if (read.error !== undefined) return
		const entries = form.entries.map((entry, i) => ({ input: entry.input, pages: read.value.pages[i] }))
		const done = await run.run('merging PDFs', () => mergeAction(app, entries, read.value.name, form.retire))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[]}
	{run}
	{notes}
	actions={[
		{ label: 'Merge', cta: true, disabled: form.read.error !== undefined, onclick: () => void merge() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<ol class="oxidian-pdf-merge-list">
		{#each form.entries as entry, i (entry)}
			<li>
				<span class="oxidian-pdf-tool-file">{entry.input.file.name}</span>
				<span class="oxidian-pdf-tool-meta">{entry.input.pages} {entry.input.pages === 1 ? 'page' : 'pages'}</span>
				<TextInput label="Pages of {entry.input.file.name}" value={entry.pages} placeholder="All pages" onchange={(value) => (entry.pages = value)} />
				<button aria-label="Move up" disabled={i === 0} onclick={() => form.move(i, -1)}>↑</button>
				<button aria-label="Move down" disabled={i === form.entries.length - 1} onclick={() => form.move(i, 1)}>↓</button>
				<button aria-label="Remove {entry.input.file.name}" onclick={() => form.remove(i)}>✕</button>
				{#if entry.read.error !== undefined}
					<p class="oxidian-pdf-tool-error">{entry.read.error}</p>
				{/if}
			</li>
		{/each}
	</ol>
	<button disabled={run.busy} onclick={() => void addFile()}>Add a PDF…</button>
	<SettingItem name="Name">
		<TextInput label="Name" value={form.name} onchange={(value) => (form.name = value)} />
	</SettingItem>
	<SettingItem name="Trash the originals" description="And point links to their pages at the merged PDF.">
		<Toggle label="Trash the originals" checked={form.retire} onchange={(value) => (form.retire = value)} />
	</SettingItem>
	{#if form.read.error !== undefined && form.entries.length >= 2}
		<p class="oxidian-pdf-tool-error">{form.read.error}</p>
	{/if}
</ToolFrame>
